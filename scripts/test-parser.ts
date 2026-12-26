/**
 * CLI verification for the statement PDF parsers. This IS the acceptance test
 * for Step 02. Parses the private sample PDFs and asserts their known numbers,
 * transaction counts, categorization, and PCI hygiene.
 *
 * The PDFs and the numbers they must produce are personal, so they live only
 * in the gitignored test-pdfs/ (see scripts/private-fixtures.ts). TPBank always
 * runs; VIB runs when its PDF and password are present.
 *
 * Run: pnpm tsx scripts/test-parser.ts
 */

import fs from 'fs/promises';
import { extractPdfText } from '../packages/domain/src/parsers/pdf-text';
import { parseTPBankStatement } from '../packages/domain/src/parsers/tpbank';
import { parseVIBStatement } from '../packages/domain/src/parsers/vib';
import type { Statement } from '../packages/domain/src/schemas';
import { expectations, pdfPasswords, privatePdf, type ExpectedStatement } from './private-fixtures';

let failures = 0;

function check(label: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  ✓ ${label}`);
  } else {
    failures += 1;
    console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function checkExpected(statement: Statement, expected: ExpectedStatement): void {
  const same = (label: string, actual: unknown, wanted: unknown) =>
    check(`${label} matches`, actual === wanted, `${String(actual)} vs ${String(wanted)}`);
  for (const [name, value] of Object.entries(expected.totals)) {
    same(name, statement.totals[name as keyof Statement['totals']], value);
  }
  same('cardLast4', statement.cardLast4, expected.cardLast4);
  same('creditLimit', statement.creditLimit, expected.creditLimit);
  same('transactions.length', statement.transactions.length, expected.transactionCount);
  if (expected.statementDate) same('statementDate', statement.statementDate, expected.statementDate);
  if (expected.paymentDueDate) same('paymentDueDate', statement.paymentDueDate, expected.paymentDueDate);
}

/** The last four digits are the one card fragment a statement may keep. */
function leaksPrivateValue(serialized: string, cardLast4: string): boolean {
  return expectations!.neverPublish.some((v) => v !== cardLast4 && serialized.includes(v));
}

async function main(): Promise<void> {
  const fixture = privatePdf('tpbank');
  if (!expectations || !fixture) {
    throw new Error('test-pdfs/expected.json or the PDF it names is missing');
  }
  const expected = expectations.tpbank;
  const statement = await parseTPBankStatement(await fs.readFile(fixture));

  console.log('\n--- TPBank: totals, header, transactions ---');
  checkExpected(statement, expected);

  // Reconciliation: prev - payment + spend + installments - cashback + fees = balance.
  const payment = statement.transactions
    .filter((t) => t.category === 'Payment')
    .reduce((s, t) => s + Math.abs(t.amountVnd), 0);
  const reconciled =
    statement.totals.previousBalance -
    payment +
    statement.totals.totalSpend +
    statement.totals.totalInstallments -
    statement.totals.totalCashback +
    statement.totals.totalFeesAndInterest;
  check(
    'reconciliation === statementBalance',
    reconciled === statement.totals.statementBalance,
    `${reconciled} vs ${statement.totals.statementBalance}`,
  );

  console.log('\n--- Categorization (known merchants must not be "Other") ---');
  const findCat = (needle: RegExp): string | undefined =>
    statement.transactions.find((t) => needle.test(t.description))?.category;
  const known: Array<[string, RegExp]> = [
    ['Shopee', /shopee/i],
    ['AWS', /^aws$/i],
    ['Apple', /apple/i],
    ['Foody', /foody/i],
    ['Agoda', /agoda/i],
    ['Steam', /steam/i],
  ];
  for (const [name, re] of known) {
    const cat = findCat(re);
    check(`${name} categorized (not Other)`, !!cat && cat !== 'Other', cat ?? 'NOT FOUND');
  }

  console.log('\n--- PCI hygiene ---');
  const serialized = JSON.stringify(statement);
  check('contains none of the private card fragments', !leaksPrivateValue(serialized, expected.cardLast4));
  check("does NOT contain mask 'xxxxxx'", !serialized.includes('xxxxxx'));
  // Amounts reach nine digits, so look for a longer run: only a card number has one.
  check(
    'no 11+ digit run (no full PAN)',
    !/\d{11,}/.test(serialized),
    (serialized.match(/\d{11,}/) ?? ['n/a'])[0],
  );

  const vibFixture = privatePdf('vib');
  const passwords = pdfPasswords();
  if (vibFixture && passwords.length > 0) {
    console.log('\n--- VIB ---');
    const buffer = await fs.readFile(vibFixture);
    const { password } = await extractPdfText(buffer, passwords);
    const vib = await parseVIBStatement(buffer, password);
    check('bank === "VIB"', vib.bank === 'VIB', vib.bank);
    checkExpected(vib, expectations.vib);
    const vibSerialized = JSON.stringify(vib);
    check(
      'no PAN or cardholder name in output',
      !/\d{6}[x*]{6}\d{4}/i.test(vibSerialized) &&
        !leaksPrivateValue(vibSerialized, vib.cardLast4) &&
        !vibSerialized.includes('NGUYEN') &&
        vib.transactions.every((t) => !/\d{9,}/.test(t.description)),
    );
  } else {
    console.log('\n--- VIB: PDF or password absent, skipped ---');
  }

  console.log('');
  if (failures > 0) {
    console.error(`${failures} CHECK(S) FAILED`);
    process.exit(1);
  }
  console.log('ALL CHECKS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
