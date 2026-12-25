import { describe, expect, it } from 'vitest';

import type { Statement, Transaction } from '@cashight/domain/schemas';
import { recategorize } from '../recategorize-statements';

const txn = (description: string, category: string, amountVnd = 100_000): Transaction => ({
  date: '2026-12-03', postingDate: '2026-12-05', description, currency: 'VND',
  originalAmount: Math.abs(amountVnd), amountVnd, category, isInstallment: false, isInternational: false,
});

const statement = (transactions: Transaction[]): Statement => ({
  bank: 'TPBank', cardLast4: '1234', statementDate: '2026-12-21', paymentDueDate: '2027-01-05', creditLimit: 50_000_000,
  totals: {
    previousBalance: 0, statementBalance: 0, minimumPayment: 0,
    totalSpend: 0, totalInstallments: 0, totalCashback: 0, totalFeesAndInterest: 0,
  },
  transactions,
});

describe('recategorize', () => {
  it('files "Other" rows by the current rules and the private labels, changing nothing else', () => {
    const stored = statement([txn('ADIDAS VIETNAM', 'Other'), txn('SHOP A', 'Other'), txn('SHOP B', 'Other')]);
    const result = recategorize(stored, { 'SHOP A': 'Food & Dining' });
    expect(result?.transactions.map((t) => t.category)).toEqual(['Shopping', 'Food & Dining', 'Other']);
    expect({ ...result, transactions: result?.transactions.map((t) => ({ ...t, category: 'Other' })) }).toEqual(stored);
  });

  it('never touches a row that already has a category', () => {
    expect(recategorize(statement([txn('ADIDAS VIETNAM', 'Installments'), txn('SHOP A', 'Travel')]), { 'SHOP A': 'Shopping' })).toBeNull();
  });

  it('is idempotent', () => {
    const once = recategorize(statement([txn('ADIDAS VIETNAM', 'Other')]));
    expect(once && recategorize(once)).toBeNull();
  });

  it('ignores labels that match an inherited property name', () => {
    expect(recategorize(statement([txn('constructor', 'Other')]))).toBeNull();
  });
});
