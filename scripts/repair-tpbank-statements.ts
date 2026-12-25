/**
 * Repair TPBank statements stored before the parser fix in PR #257, without the
 * original PDFs. Installment plans paid off early, which used to be stored as
 * purchases, are moved to installments as well.
 *
 * The stored JSON has every row and both balances, but not the section each row
 * came from. The only thing that cannot be read off a row is whether a block of
 * stored credits is real cashback or misread purchases, so both readings are
 * tried and a statement is changed only when exactly one of them adds up to its
 * closing balance. Anything else is reported and left alone.
 *
 * One gap is accepted: in some months the old parser also dropped a single
 * foreign-merchant fee row, so the rows fall short by exactly that fee. The row
 * cannot be recovered without the PDF. It is reported, never invented, so the
 * fee total of such a month stays short by the same amount.
 *
 * Usage (dry run unless --apply is given; prints totals, never rows):
 *   pnpm tsx scripts/repair-tpbank-statements.ts --bucket <b> --table <t> [--apply]
 *
 * The statements bucket is versioned, so an applied change can be undone from
 * the previous object version for 90 days.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

import { categorize, stripDiacritics } from '@cashight/domain/categorize';
import { CONVERSION_RE, FOREIGN_FEE_RE, isEarlyPayoff } from '@cashight/domain/parsers/tpbank';
import { StatementSchema, type Statement, type Transaction } from '@cashight/domain/schemas';

export type RepairResult =
  | { status: 'ok' }
  | { status: 'repaired'; statement: Statement; missingFee: number }
  | { status: 'unresolved'; reason: string };

/** TPBank's minimum foreign-merchant fee, in VND. */
const FOREIGN_FEE_VND = 11_000;

const isFee = (t: Transaction) => t.category === 'Fees & Interest';
const sum = (rows: Transaction[]) => rows.reduce((total, t) => total + t.amountVnd, 0);

/** Files an early installment payoff under installments; other rows are unchanged. */
function asPayoff(t: Transaction): Transaction {
  return !t.isInstallment && isEarlyPayoff(t) ? { ...t, category: 'Installments', isInstallment: true } : t;
}

/** One reading of the stored rows. */
function reread(stored: Statement, creditsArePurchases: boolean): Transaction[] {
  const feeMerchants = stored.transactions.flatMap((t) => {
    const merchant = stripDiacritics(t.description).match(FOREIGN_FEE_RE)?.[1];
    return merchant ? [merchant.trim().toLowerCase()] : [];
  });

  return stored.transactions.map((t) => {
    const plain = stripDiacritics(t.description);
    const magnitude = Math.abs(t.amountVnd);

    if (CONVERSION_RE.test(plain)) {
      return { ...t, category: 'Installments', isInstallment: false, amountVnd: -magnitude };
    }
    // Only the wording rules are re-applied. The other categories were decided
    // on the full description, which is not stored.
    const category = categorize(t.description);
    if (category === 'Payment') return { ...t, category, amountVnd: -magnitude };
    if (category === 'Fees & Interest') {
      return { ...t, category, isInstallment: false, amountVnd: magnitude };
    }
    if (t.category === 'Cashback') return { ...t, amountVnd: -magnitude };
    if (t.amountVnd < 0 && creditsArePurchases) {
      const isInternational =
        t.isInternational || feeMerchants.some((m) => plain.toLowerCase().includes(m));
      return asPayoff({ ...t, amountVnd: magnitude, isInternational });
    }
    return asPayoff(t);
  });
}

function withTotals(stored: Statement, transactions: Transaction[]): Statement {
  const cashback = transactions.filter(
    (t) => t.amountVnd < 0 && t.category !== 'Payment' && !CONVERSION_RE.test(stripDiacritics(t.description)),
  );
  return StatementSchema.parse({
    ...stored,
    transactions,
    totals: {
      ...stored.totals,
      totalSpend: sum(transactions.filter((t) => t.amountVnd > 0 && !t.isInstallment && !isFee(t))),
      totalInstallments: sum(transactions.filter((t) => t.isInstallment)),
      totalCashback: Math.abs(sum(cashback)),
      totalFeesAndInterest: sum(transactions.filter(isFee)),
    },
  });
}

/**
 * Spend by section: the stored section total, plus purchases read back from
 * credits, less the early payoffs moved to installments.
 */
function sectionSpend(stored: Statement, transactions: Transaction[]): number {
  return transactions.reduce((total, t, i) => {
    const before = stored.transactions[i];
    const readBack = before.amountVnd < 0 && t.amountVnd > 0 ? t.amountVnd : 0;
    const paidOff = t.isInstallment && !before.isInstallment ? t.amountVnd : 0;
    return total + readBack - paidOff;
  }, stored.totals.totalSpend);
}

export function repairStatement(stored: Statement): RepairResult {
  const { previousBalance, statementBalance } = stored.totals;
  const readings = [reread(stored, false), reread(stored, true)].map((rows) => ({
    rows,
    missingFee: statementBalance - previousBalance - sum(rows),
  }));
  const distinct = [...new Map(readings.map((r) => [JSON.stringify(r.rows), r])).values()];
  const exact = distinct.filter((r) => r.missingFee === 0);
  const matches = exact.length > 0 ? exact : distinct.filter((r) => r.missingFee === FOREIGN_FEE_VND);
  if (matches.length !== 1) {
    return {
      status: 'unresolved',
      reason: `${matches.length === 0 ? 'no reading matches' : 'two readings match'} the closing balance`,
    };
  }
  const [{ rows, missingFee }] = matches;
  const statement = withTotals(stored, rows);
  if (statement.totals.totalSpend !== sectionSpend(stored, rows)) {
    return { status: 'unresolved', reason: 'spend by category and by section disagree' };
  }
  return JSON.stringify(statement) === JSON.stringify(StatementSchema.parse(stored))
    ? { status: 'ok' }
    : { status: 'repaired', statement, missingFee };
}

function readOption(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const summary = ({ totals: t }: Statement) =>
  `spend=${t.totalSpend} installments=${t.totalInstallments} cashback=${t.totalCashback} fees=${t.totalFeesAndInterest}`;

async function main(): Promise<void> {
  const bucket = readOption('--bucket');
  const table = readOption('--table');
  if (!bucket || !table) {
    throw new Error('Usage: pnpm tsx scripts/repair-tpbank-statements.ts --bucket <b> --table <t> [--apply]');
  }
  const apply = process.argv.includes('--apply');
  const region = process.env.AWS_REGION ?? 'ap-southeast-1';
  const s3 = new S3Client({ region });
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));

  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: 'users/primary/statements/', ContinuationToken: token }),
    );
    keys.push(...(page.Contents ?? []).flatMap((o) => (o.Key?.endsWith('.json') ? [o.Key] : [])));
    token = page.NextContinuationToken;
  } while (token);

  const counts = { ok: 0, repaired: 0, unresolved: 0, otherBank: 0 };
  for (const key of keys.sort()) {
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const stored = StatementSchema.parse(JSON.parse(await object.Body!.transformToString()));
    if (stored.bank !== 'TPBank') {
      counts.otherBank += 1;
      continue;
    }
    const month = stored.statementDate.slice(0, 7);
    const result = repairStatement(stored);
    counts[result.status] += 1;
    if (result.status === 'ok') {
      console.log(`${month} ok`);
      continue;
    }
    if (result.status === 'unresolved') {
      console.log(`${month} UNRESOLVED: ${result.reason}`);
      continue;
    }
    console.log(`${month} ${apply ? 'repairing' : 'would repair'}\n  from ${summary(stored)}\n  to   ${summary(result.statement)}`);
    if (result.missingFee) console.log(`  note: one fee row of ${result.missingFee} is missing and was not recovered`);

    const Key = { PK: 'WORKSPACE#primary', SK: `STATEMENT#${month}#${stored.cardLast4}` };
    const { Item } = await db.send(new GetCommand({ TableName: table, Key }));
    if (Item?.objectKey !== key) throw new Error(`${month}: metadata record does not point at this object`);
    if (!apply) continue;

    // IfMatch: never overwrite a statement uploaded since it was read.
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: JSON.stringify(result.statement),
        ContentType: 'application/json',
        Metadata: object.Metadata,
        IfMatch: object.ETag,
      }),
    );
    await db.send(
      new UpdateCommand({
        TableName: table,
        Key,
        UpdateExpression: 'SET totalSpend = :spend',
        ConditionExpression: 'objectKey = :key',
        ExpressionAttributeValues: { ':spend': result.statement.totals.totalSpend, ':key': key },
      }),
    );
  }
  console.log(`${apply ? '' : 'dry-run '}${JSON.stringify(counts)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
