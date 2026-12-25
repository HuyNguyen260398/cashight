import { describe, expect, it } from 'vitest';

import { aggregate } from '@cashight/domain/aggregations';
import { byCategory, topMerchants, totalSpend } from '@cashight/domain/dashboard-aggregations';
import type { Statement, Transaction } from '@cashight/domain/schemas';

const txn = (description: string, category: string, amountVnd: number, date = '2026-03-02'): Transaction => ({
  date, postingDate: date, description, currency: 'VND', originalAmount: Math.abs(amountVnd), amountVnd, category,
  isInstallment: category === 'Installments' && amountVnd > 0, isInternational: false,
});
const credit = (merchant: string, amountVnd: number, date = '2026-03-05') =>
  txn(`Giao dich chuyen doi tra gop ${merchant}`, 'Installments', -amountVnd, date);

const statement = (transactions: Transaction[], spend = 0): Statement => ({
  bank: 'TPBank', cardLast4: '1234', statementDate: '2026-03-21', paymentDueDate: '2026-04-05', creditLimit: 50_000_000,
  totals: {
    previousBalance: 0, statementBalance: 0, minimumPayment: 0,
    totalSpend: spend, totalInstallments: 0, totalCashback: 0, totalFeesAndInterest: 0,
  },
  transactions,
});
const categories = (s: Statement) => Object.fromEntries(byCategory(s).map((c) => [c.category, c.value]));

describe('purchases converted to installments', () => {
  const converted = statement(
    [
      txn('SHOP A', 'Shopping', 1_200_000),
      credit('SHOP A', 1_200_000),
      txn('SHOP A', 'Installments', 100_000),
      txn('SHOP B', 'Shopping', 300_000),
    ],
    1_500_000,
  );

  it('count once in the categories, as their monthly payments', () => {
    expect(categories(converted)).toEqual({ Shopping: 300_000, Installments: 100_000 });
  });

  it('count once in the top merchants', () => {
    expect(topMerchants(converted, 10).map((m) => [m.merchant, m.value, m.category])).toEqual([
      ['SHOP B', 300_000, 'Shopping'],
      ['SHOP A', 100_000, 'Installments'],
    ]);
  });

  it('stay in total spend', () => {
    expect(totalSpend(converted)).toBe(1_500_000);
    const view = aggregate([converted], { type: 'year', year: 2026 });
    expect(view.totals.totalSpend).toBe(1_500_000);
    expect(view.byCategory.map((c) => [c.category, c.value])).toEqual([
      ['Shopping', 300_000],
      ['Installments', 100_000],
    ]);
  });

  it('are kept when no purchase has the exact amount', () => {
    expect(categories(statement([txn('SHOP A', 'Shopping', 1_200_000), credit('SHOP A', 1_100_000)]))).toEqual({
      Shopping: 1_200_000,
    });
  });

  it('never match a purchase made after the conversion', () => {
    const s = statement([txn('SHOP A', 'Shopping', 1_200_000, '2026-03-10'), credit('SHOP A', 1_200_000)]);
    expect(categories(s)).toEqual({ Shopping: 1_200_000 });
  });

  it('cancel one purchase each, preferring the same merchant', () => {
    const s = statement([
      txn('SHOP A', 'Shopping', 1_200_000),
      txn('SHOP B', 'Travel', 1_200_000, '2026-03-04'),
      credit('SHOP A', 1_200_000),
    ]);
    expect(categories(s)).toEqual({ Travel: 1_200_000 });
  });

  it('match by amount when the credit names the merchant differently', () => {
    expect(categories(statement([txn('AWS', 'Software & Subscriptions', 900_000), credit('Amazon web services', 900_000)]))).toEqual({});
  });

  it('are not triggered by cashback or payments of the same amount', () => {
    const s = statement([
      txn('SHOP A', 'Shopping', 500_000),
      txn('HOAN TIEN', 'Cashback', -500_000, '2026-03-06'),
      txn('TT QUA TPBANK', 'Payment', -500_000, '2026-03-06'),
    ]);
    expect(categories(s)).toEqual({ Shopping: 500_000 });
  });
});

describe('top merchants with numbered installments', () => {
  const names = (rows: Transaction[]) => topMerchants(statement(rows), 10).map((m) => [m.merchant, m.value]);

  it('combines TPBank payments under the shop', () => {
    expect(
      names([
        txn('SHOP A', 'Installments', 100_000),
        txn('SHOP A 17/01/2026 - KY 2/9', 'Installments', 100_000),
        txn('SHOP A 17/01/2026 - KY 3/9', 'Installments', 100_000),
        txn('Amazon web services 05/01/2026 - KY 1/6', 'Installments', 50_000),
      ]),
    ).toEqual([['SHOP A', 300_000], ['AWS', 50_000]]);
  });

  it('combines VIB payments under the shop', () => {
    expect(
      names([
        txn('GD GOC TRA GOP KY HAN 1/12 TAI SHOP B', 'Installments', 100_000),
        txn('GD GOC TRA GOP KY HAN 2/12 TAI SHOP B', 'Installments', 100_000),
      ]),
    ).toEqual([['SHOP B', 200_000]]);
  });

  it('combines them across statements', () => {
    const first = statement([txn('SHOP A 17/01/2026 - KY 2/9', 'Installments', 100_000)]);
    const second = { ...statement([txn('SHOP A 17/01/2026 - KY 3/9', 'Installments', 100_000)]), statementDate: '2026-04-21' };
    const view = aggregate([first, second], { type: 'year', year: 2026 });
    expect(view.topMerchants.map((m) => [m.merchant, m.value])).toEqual([['SHOP A', 200_000]]);
  });

  it('leaves the names of ordinary purchases alone', () => {
    expect(names([txn('SHOP A 17/01/2026 - KY 2/9', 'Shopping', 100_000)])).toEqual([['SHOP A 17/01/2026 - KY 2/9', 100_000]]);
  });
});
