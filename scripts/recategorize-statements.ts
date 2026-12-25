/**
 * Apply the current category rules to stored statements.
 *
 * Categories are saved when a statement is parsed, so new rules do not reach
 * older months. Only rows filed under "Other" are touched, and only their
 * category: amounts, totals and metadata stay as they are.
 *
 * --labels names a JSON file of { "<stored description>": "<category>" } for
 * shops too personal to name in this public repository. Keep it in
 * .migration-private/, which is gitignored.
 *
 * Usage (dry run unless --apply is given; prints category totals, never rows):
 *   pnpm tsx scripts/recategorize-statements.ts --bucket <b> [--labels <file>] [--apply]
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { z } from 'zod';

import { categorize } from '@cashight/domain/categorize';
import { StatementSchema, type Statement } from '@cashight/domain/schemas';

const LabelsSchema = z.record(
  z.string(),
  z.enum([
    'E-commerce', 'Food & Dining', 'Groceries', 'Shopping', 'Software & Subscriptions', 'Entertainment', 'Travel',
  ]),
);
export type Labels = z.infer<typeof LabelsSchema>;

/** The statement with its "Other" rows filed again, or null when none changes. */
export function recategorize(stored: Statement, labels: Labels = {}): Statement | null {
  let changed = false;
  const transactions = stored.transactions.map((t) => {
    if (t.category !== 'Other') return t;
    const label = Object.hasOwn(labels, t.description) ? labels[t.description] : undefined;
    const category = label ?? categorize(t.description);
    if (category === 'Other') return t;
    changed = true;
    return { ...t, category };
  });
  return changed ? { ...stored, transactions } : null;
}

function readOption(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  const bucket = readOption('--bucket');
  if (!bucket) {
    throw new Error('Usage: pnpm tsx scripts/recategorize-statements.ts --bucket <b> [--labels <file>] [--apply]');
  }
  const labelsFile = readOption('--labels');
  const labels = labelsFile ? LabelsSchema.parse(JSON.parse(await readFile(labelsFile, 'utf8'))) : {};
  const apply = process.argv.includes('--apply');
  const s3 = new S3Client({ region: process.env.AWS_REGION ?? 'ap-southeast-1' });

  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: 'users/primary/statements/', ContinuationToken: token }),
    );
    keys.push(...(page.Contents ?? []).flatMap((o) => (o.Key?.endsWith('.json') ? [o.Key] : [])));
    token = page.NextContinuationToken;
  } while (token);

  let updated = 0;
  const moved = new Map<string, { rows: number; vnd: number }>();
  for (const key of keys.sort()) {
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const stored = StatementSchema.parse(JSON.parse(await object.Body!.transformToString()));
    const result = recategorize(stored, labels);
    if (!result) continue;
    updated += 1;
    let rows = 0;
    result.transactions.forEach((t, i) => {
      if (t.category === stored.transactions[i].category) return;
      rows += 1;
      const group = `${stored.bank} ${stored.statementDate.slice(0, 4)} ${t.category}`;
      const total = moved.get(group) ?? { rows: 0, vnd: 0 };
      moved.set(group, { rows: total.rows + 1, vnd: total.vnd + t.amountVnd });
    });
    console.log(`${stored.bank} ${stored.statementDate.slice(0, 7)} ${apply ? 'updating' : 'would update'} ${rows} row(s)`);
    if (!apply) continue;
    // IfMatch: never overwrite a statement uploaded since it was read.
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: JSON.stringify(result),
        ContentType: 'application/json',
        Metadata: object.Metadata,
        IfMatch: object.ETag,
      }),
    );
  }
  for (const [group, { rows, vnd }] of [...moved].sort()) console.log(`  ${group}: ${rows} row(s), ${vnd} VND`);
  console.log(`${apply ? '' : 'dry-run '}statements=${keys.length} updated=${updated}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
