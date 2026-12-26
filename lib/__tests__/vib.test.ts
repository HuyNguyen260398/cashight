/**
 * Vitest suite for @cashight/domain/parsers/vib.
 *
 * The synthetic-layout tests always run. The real-fixture acceptance test is
 * skipped when test-pdfs/ is absent (it is gitignored), so CI stays green.
 */

import fs from 'fs';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  parseVIBStatement,
  parseVibStatementFromLayout,
} from '@cashight/domain/parsers/vib';
import type { LayoutPage } from '@cashight/domain/parsers/pdf-layout';
import { extractPdfText } from '@cashight/domain/parsers/pdf-text';
import type { Statement } from '@cashight/domain/schemas';
import { expectations, pdfPasswords, privatePdf } from '../../scripts/private-fixtures';

const pdfPath = privatePdf('vib');
const passwords = pdfPasswords();
const expected = expectations?.vib;

/** A minimal but structurally faithful stand-in for the real July 2026 page. */
function syntheticPages(): LayoutPage[] {
  const row = (y: number, cells: Array<[number, string]>) => ({
    y,
    cells: cells.map(([x, text]) => ({ x, text })),
  });
  return [
    {
      pageNumber: 1,
      rows: [
        row(664, [
          [30, 'Số thẻ chính'],
          [82, '(Primary Card Number)'],
          [213, '555555******8765'],
        ]),
        row(624, [
          [30, 'Hạn mức tín dụng'],
          [101, '(Credit Limit)'],
          [220, '150,000,000.00'],
        ]),
        row(604, [
          [30, 'Hạn mức tín dụng dự phòng'],
          [140, '(Extra Limit)'],
          [229, '5,000,000.00'],
        ]),
        row(524, [
          [30, 'Ngày sao kê'],
          [78, '(Statement Date)'],
          [236, '25/07/2026'],
          [289, 'Dư nợ kỳ trước (VND)'],
          [377, '(Previous Balance)'],
          [518, '2,509,900.00'],
        ]),
        row(504, [
          [30, 'Ngày đến hạn thanh toán'],
          [129, '(Payment Due Date)'],
          [236, '10/08/2026'],
          [289, 'Phát sinh nợ trong kỳ (VND)'],
          [399, '(Total Debit Transaction)'],
          [518, '2,509,900.00'],
        ]),
        row(464, [
          [30, 'Số TK trích nợ'],
          [87, '(Auto Debit Account)'],
          [209, '100000000000001'],
          [289, 'Dư nợ cuối kỳ (VND)'],
          [371, '(End Balance)'],
          [518, '2,509,900.00'],
        ]),
        row(444, [
          [289, 'Thanh toán tối thiểu (VND)'],
          [395, '(Minimum Payment Due)'],
          [518, '2,504,500.00'],
        ]),
        row(414, [
          [30, 'Chi tiết giao dịch'],
          [101, '(Transaction info)'],
        ]),
        row(363, [
          [30, 'Số thẻ / Số tài khoản'],
          [172, '000000000123456'],
        ]),
        row(336, [
          [30, '01/07/2026'],
          [101, '01/07/2026'],
          [172, '555555xxxxxx8765-000000000123456 - NGUYEN'],
          [362, '6012-Member Financial'],
          [516, '-2,509,900.00'],
        ]),
        row(326, [[172, 'VAN A - Thanh toan sao ke the Master Card']]),
        row(317, [[172, '06/2026']]),
        row(277, [
          [30, '11/05/2026'],
          [101, '11/07/2026'],
          [172, 'GD GOC TRA GOP KY HAN 3/12 TAI'],
          [518, '2,500,000.00'],
        ]),
        row(267, [[172, 'CELLPHONES']]),
        row(258, [
          [30, '25/07/2026'],
          [101, '25/07/2026'],
          [172, 'Phi dich vu SMS The 555555******8765 THANG'],
          [534, '9,900.00'],
        ]),
        row(248, [[172, '072026']]),
        row(232, [
          [30, 'Phát sinh nợ trong kỳ (VND)'],
          [139, '(Total Debit Transaction)'],
          [518, '2,509,900.00'],
        ]),
      ],
    },
  ];
}

describe('parseVibStatementFromLayout', () => {
  const stmt = parseVibStatementFromLayout(syntheticPages());

  it('reports the bank as VIB', () => {
    expect(stmt.bank).toBe('VIB');
  });

  it('derives cardLast4 from the already-masked primary card number', () => {
    expect(stmt.cardLast4).toBe('8765');
  });

  it('reads the header dates', () => {
    expect(stmt.statementDate).toBe('2026-07-25');
    expect(stmt.paymentDueDate).toBe('2026-08-10');
  });

  it('reads the credit limit, not the extra limit', () => {
    expect(stmt.creditLimit).toBe(150_000_000);
  });

  it('reads the balances, ignoring the auto-debit account number', () => {
    expect(stmt.totals.previousBalance).toBe(2_509_900);
    expect(stmt.totals.statementBalance).toBe(2_509_900);
    expect(stmt.totals.minimumPayment).toBe(2_504_500);
  });

  it('splits debits into spend, installments, and fees', () => {
    expect(stmt.totals.totalSpend).toBe(0);
    expect(stmt.totals.totalInstallments).toBe(2_500_000);
    expect(stmt.totals.totalFeesAndInterest).toBe(9_900);
    expect(stmt.totals.totalCashback).toBe(0);
  });

  it('returns one transaction per dated row, skipping card sub-headers', () => {
    expect(stmt.transactions).toHaveLength(3);
  });

  it('signs credits negative and debits positive', () => {
    expect(stmt.transactions[0].amountVnd).toBe(-2_509_900);
    expect(stmt.transactions[1].amountVnd).toBe(2_500_000);
  });

  it('folds wrapped description lines into the transaction above', () => {
    expect(stmt.transactions[1].description).toContain('CELLPHONES');
  });

  it('scrubs the cardholder name and PAN out of descriptions', () => {
    const serialized = JSON.stringify(stmt.transactions);
    expect(serialized).not.toContain('NGUYEN');
    expect(serialized).not.toContain('8765-');
    expect(serialized).not.toContain('123456');
  });

  it('flags the installment row', () => {
    expect(stmt.transactions[1].isInstallment).toBe(true);
    expect(stmt.transactions[1].category).toBe('Installments');
  });

  it('throws when the debit total does not reconcile', () => {
    const pages = syntheticPages();
    const summary = pages[0].rows.find((r) =>
      r.cells.some((c) => c.text.startsWith('Phát sinh nợ trong kỳ')),
    )!;
    // Also corrupt the header copy so both occurrences disagree with the rows.
    for (const page of pages) {
      for (const r of page.rows) {
        for (const c of r.cells) {
          if (c.text === '2,509,900.00' && c.x >= 450) c.text = '9,999,999.00';
        }
      }
    }
    expect(summary).toBeDefined();
    expect(() => parseVibStatementFromLayout(pages)).toThrow(/reconcile/i);
  });
});

describe.skipIf(!pdfPath || passwords.length === 0)('parseVIBStatement — real fixture', () => {
  let stmt: Statement;

  beforeAll(async () => {
    const buffer = fs.readFileSync(pdfPath!);
    const { password } = await extractPdfText(buffer, passwords);
    stmt = await parseVIBStatement(buffer, password);
  });

  it('matches the private acceptance numbers', () => {
    expect(stmt.bank).toBe('VIB');
    expect(stmt.cardLast4).toBe(expected!.cardLast4);
    expect(stmt.statementDate).toBe(expected!.statementDate);
    expect(stmt.paymentDueDate).toBe(expected!.paymentDueDate);
    expect(stmt.creditLimit).toBe(expected!.creditLimit);
    expect(stmt.totals).toMatchObject(expected!.totals);
    expect(stmt.transactions).toHaveLength(expected!.transactionCount);
  });

  it('never leaks a PAN or the cardholder name', () => {
    const serialized = JSON.stringify(stmt);
    expect(serialized).not.toMatch(/\d{6}[x*]{6}\d{4}/i);
    expect(serialized).not.toContain('NGUYEN');

    // The long-digit-run check applies to descriptions only: numeric fields
    // legitimately reach nine digits (a credit limit above 100 million).
    for (const txn of stmt.transactions) {
      expect(txn.description).not.toMatch(/\d{9,}/);
    }
  });
});
