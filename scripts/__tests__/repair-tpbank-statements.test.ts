import { describe, expect, it } from 'vitest';

import type { Statement, Transaction } from '@cashight/domain/schemas';
import { repairStatement } from '../repair-tpbank-statements';

const txn = (description: string, amountVnd: number, category: string, extra: Partial<Transaction> = {}): Transaction => ({
  date: '2026-12-03', postingDate: '2026-12-05', description, currency: 'VND',
  originalAmount: Math.abs(amountVnd), amountVnd, category, isInstallment: false, isInternational: false, ...extra,
});

function stored(closing: number, totals: Partial<Statement['totals']>, transactions: Transaction[]): Statement {
  return {
    bank: 'TPBank', cardLast4: '1234', statementDate: '2026-12-21', paymentDueDate: '2027-01-05', creditLimit: 50_000_000,
    totals: {
      previousBalance: 1_000_000, statementBalance: closing, minimumPayment: 0,
      totalSpend: 0, totalInstallments: 0, totalCashback: 0, totalFeesAndInterest: 0, ...totals,
    },
    transactions,
  };
}

const PAYMENT = txn('TT QUA TPBANK EBANK', -1_000_000, 'Payment');
const FEE = 'Phí quản lý giao dịch đồng Việt Nam tại các đơn vị chấp nhận thẻ nước ngoài APPLE.COM/BILL';

describe('repairStatement', () => {
  it('leaves a correct statement alone, including refunds in the cashback section', () => {
    const statement = stored(250_000, { totalSpend: 300_000, totalCashback: 50_000 }, [
      PAYMENT, txn('Adobe', -50_000, 'Software & Subscriptions'), txn('Foody', 300_000, 'Food & Dining'),
    ]);
    expect(repairStatement(statement)).toEqual({ status: 'ok' });
  });

  it('turns misread credits back into purchases and fixes payments, fees and conversions', () => {
    const result = repairStatement(
      stored(480_000, { totalInstallments: 120_000, totalCashback: 349_000, totalFeesAndInterest: 11_000 }, [
        txn('Thanh toan du no qua App', 1_000_000, 'Other'),
        txn('Giao dich chuyen doi tra gop SHOP B', 0, 'Other'),
        txn('SHOP B', 100_000, 'Installments', { isInstallment: true }),
        txn('APPLE.COM/BILL', -49_000, 'Software & Subscriptions'),
        txn('Foody', -300_000, 'Food & Dining'),
        txn(FEE, 11_000, 'Software & Subscriptions'),
        txn('Phi chuyen doi giao dich tra gop', 20_000, 'Installments', { isInstallment: true }),
      ]),
    );
    expect(result).toMatchObject({
      status: 'repaired', missingFee: 0,
      statement: { totals: { totalSpend: 349_000, totalInstallments: 100_000, totalCashback: 0, totalFeesAndInterest: 31_000 } },
    });
    if (result.status !== 'repaired') return;
    expect(result.statement.transactions.map((t) => [t.category, t.isInternational])).toEqual([
      ['Payment', false], ['Installments', false], ['Installments', false],
      ['Software & Subscriptions', true], ['Food & Dining', false],
      ['Fees & Interest', false], ['Fees & Interest', false],
    ]);
  });

  it('credits back a converted purchase', () => {
    const result = repairStatement(
      stored(100_000, { totalSpend: 600_000, totalInstallments: 100_000 }, [
        PAYMENT, txn('Giao dich chuyen doi tra gop SHOP B', 600_000, 'Other'),
        txn('SHOP B', 100_000, 'Installments', { isInstallment: true }), txn('SHOP B', 600_000, 'Other'),
      ]),
    );
    expect(result).toMatchObject({ status: 'repaired', statement: { totals: { totalSpend: 600_000, totalInstallments: 100_000 } } });
  });

  it('repairs a month that lost one fee row, reporting the gap without adding a row', () => {
    const statement = stored(311_000, { totalCashback: 300_000 }, [PAYMENT, txn('Foody', -300_000, 'Food & Dining')]);
    const result = repairStatement(statement);
    expect(result).toMatchObject({ status: 'repaired', missingFee: 11_000, statement: { totals: { totalSpend: 300_000, totalFeesAndInterest: 0 } } });
    if (result.status === 'repaired') expect(result.statement.transactions).toHaveLength(2);
  });

  it('refuses when nothing matches the closing balance', () => {
    expect(repairStatement(stored(999, {}, [PAYMENT, txn('Foody', -300_000, 'Food & Dining')]))).toMatchObject({ status: 'unresolved' });
  });

  it('is idempotent', () => {
    const first = repairStatement(stored(300_000, { totalCashback: 300_000 }, [PAYMENT, txn('Foody', -300_000, 'Food & Dining')]));
    if (first.status !== 'repaired') throw new Error('expected a repair');
    expect(repairStatement(first.statement)).toEqual({ status: 'ok' });
  });

  it('moves an early installment payoff from spend to installments, once', () => {
    const payoff = txn('SHOP B', 700_000, 'Other', { originalAmount: 1_200_000 });
    const result = repairStatement(
      stored(1_000_000, { totalSpend: 1_000_000 }, [PAYMENT, payoff, txn('Foody', 300_000, 'Food & Dining')]),
    );
    expect(result).toMatchObject({
      status: 'repaired', missingFee: 0,
      statement: { totals: { totalSpend: 300_000, totalInstallments: 700_000 } },
    });
    if (result.status !== 'repaired') return;
    expect(result.statement.transactions[1]).toEqual({ ...payoff, category: 'Installments', isInstallment: true });
    expect(repairStatement(result.statement)).toEqual({ status: 'ok' });
  });
});
