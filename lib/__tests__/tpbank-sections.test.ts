/**
 * TPBank section and reconciliation tests on synthetic statement text, so they
 * run in CI (the real PDFs are private). Section total lines sit BELOW the rows
 * they describe, and TPBank leaves a line out when its section is empty.
 */
import { describe, expect, it } from 'vitest';

import { parseTPBankStatementFromText } from '@cashight/domain/parsers/tpbank';

const INSTALLMENTS_END = 'Giao dịch trả góp trong kỳ';
const CASHBACK_END = 'Giá trị hoàn tiền kỳ này';
const SPEND_END = 'Giá trị giao dịch thẻ kỳ này';
const FEES_END = 'Dư nợ sao kê';

const vnd = (n: number) => n.toLocaleString('de-DE');
const row = (date: string, description: string, amount: number, posted = date) =>
  `${date} ${posted} ${description} VND ${vnd(amount)} ${vnd(amount)}`;

function statement(balance: { previous: number; closing: number }, table: string[]): string {
  return [
    'Statement Date 21/12/2026',
    'Card Number 123456xxxxxx1234',
    `Last Month Balance VND ${vnd(balance.previous)}`,
    `Statement Balance VND ${vnd(balance.closing)}`,
    'Minimum Payment VND 100.000',
    'Payment Due Date 05/01/2027',
    'Credit Limit: VND 50.000.000',
    'Auto Debit Account 0000 Dư nợ sao kê',
    `Last Month Balance ${vnd(balance.previous)}`,
    ...table,
  ].join('\n');
}

const PAYMENT = row('25/11/2026', 'TT QUA TPBANK EBANK', 1_000_000);
const INSTALLMENT = row('15/10/2026', 'Giao dich tra gop SHOP A', 500_000, '15/12/2026');
const CASHBACK = row('13/12/2026', 'CREDIT_HOAN TIEN EVO', 20_000);
const PURCHASE = row('03/12/2026', 'Foody, HCM', 300_000);
const FEE = row('21/12/2026', 'Lai', 10_000);

describe('TPBank sections', () => {
  it('reads a statement with every section', () => {
    const { totals } = parseTPBankStatementFromText(
      statement({ previous: 1_000_000, closing: 790_000 }, [
        PAYMENT, INSTALLMENT, INSTALLMENTS_END, CASHBACK, CASHBACK_END, PURCHASE, SPEND_END, FEE, FEES_END,
      ]),
    );
    expect(totals).toMatchObject({
      totalSpend: 300_000, totalInstallments: 500_000, totalCashback: 20_000, totalFeesAndInterest: 10_000,
    });
  });

  it('counts purchases as spend when the month has no cashback line', () => {
    const { totals, transactions } = parseTPBankStatementFromText(
      statement({ previous: 1_000_000, closing: 810_000 }, [
        PAYMENT, INSTALLMENT, INSTALLMENTS_END, PURCHASE, SPEND_END, FEE, FEES_END,
      ]),
    );
    expect(totals).toMatchObject({ totalSpend: 300_000, totalCashback: 0, totalFeesAndInterest: 10_000 });
    expect(transactions.find((t) => t.description === 'Foody')?.amountVnd).toBe(300_000);
  });

  it('never counts a payment as cashback, spend or fees when the installments line is missing', () => {
    const withCashback = parseTPBankStatementFromText(
      statement({ previous: 1_000_000, closing: 290_000 }, [
        PAYMENT, CASHBACK, CASHBACK_END, PURCHASE, SPEND_END, FEE, FEES_END,
      ]),
    );
    expect(withCashback.totals).toMatchObject({ totalSpend: 300_000, totalInstallments: 0, totalCashback: 20_000 });

    const spendOnly = parseTPBankStatementFromText(
      statement({ previous: 1_000_000, closing: 300_000 }, [PAYMENT, PURCHASE, SPEND_END, FEES_END]),
    );
    expect(spendOnly.totals).toMatchObject({ totalSpend: 300_000, totalCashback: 0, totalFeesAndInterest: 0 });

    const feesOnly = parseTPBankStatementFromText(
      statement({ previous: 1_000_000, closing: 10_000 }, [PAYMENT, FEE, FEES_END]),
    );
    expect(feesOnly.totals).toMatchObject({ totalSpend: 0, totalFeesAndInterest: 10_000 });
  });
});

describe('TPBank payments', () => {
  it.each(['TT QUA TPBANK EBANK', 'Thanh toan du no qua App TPBank', 'Thanh toán dư nợ qua App TPBank'])(
    'treats "%s" as a credit',
    (wording) => {
      const { transactions, totals } = parseTPBankStatementFromText(
        statement({ previous: 1_000_000, closing: 800_000 }, [
          row('25/11/2026', wording, 1_000_000), INSTALLMENT, INSTALLMENTS_END, PURCHASE, SPEND_END, FEES_END,
        ]),
      );
      expect(transactions[0]).toMatchObject({ category: 'Payment', amountVnd: -1_000_000 });
      expect(totals.totalSpend).toBe(300_000);
    },
  );
});

describe('TPBank purchase converted to installments', () => {
  it('credits back the purchase and files the conversion fee under fees', () => {
    const { transactions, totals } = parseTPBankStatementFromText(
      statement({ previous: 0, closing: 120_000 }, [
        row('08/12/2026', 'Giao dich chuyen doi tra gop SHOP B', 600_000),
        row('08/12/2026', 'Giao dich tra gop SHOP B', 100_000), INSTALLMENTS_END,
        row('03/12/2026', 'SHOP B', 600_000), SPEND_END,
        row('08/12/2026', 'Phi chuyen doi giao dich tra gop', 20_000), FEES_END,
      ]),
    );
    expect(totals).toMatchObject({
      totalSpend: 600_000, totalInstallments: 100_000, totalCashback: 0, totalFeesAndInterest: 20_000,
    });
    expect(transactions.map((t) => [t.category, t.amountVnd, t.isInstallment])).toEqual([
      ['Installments', -600_000, false],
      ['Installments', 100_000, true],
      ['Other', 600_000, false],
      ['Fees & Interest', 20_000, false],
    ]);
  });
});

describe('TPBank foreign-merchant fees', () => {
  it.each([
    'Phi xu ly GD quoc te',
    'Phi quan ly Giao dich dong Viet Nam tai Don vi chap nhan the nuoc ngoai',
    'Phí quản lý giao dịch đồng Việt Nam tại đơn vị chấp nhận thẻ nước ngoài',
    'Phí quản lý giao dịch đồng Việt Nam tại các đơn vị chấp nhận thẻ nước ngoài',
  ])('files "%s" under fees and marks the purchase as international', (prefix) => {
    const { transactions, totals } = parseTPBankStatementFromText(
      statement({ previous: 0, closing: 60_000 }, [
        row('05/12/2026', 'APPLE.COM/BILL', 49_000), SPEND_END,
        row('05/12/2026', `${prefix} APPLE.COM/BILL`, 11_000), FEES_END,
      ]),
    );
    expect(totals).toMatchObject({ totalSpend: 49_000, totalFeesAndInterest: 11_000 });
    expect(transactions.map((t) => [t.category, t.isInternational])).toEqual([
      ['Software & Subscriptions', true],
      ['Fees & Interest', false],
    ]);
  });
});

describe('TPBank reconciliation', () => {
  it('rejects a statement whose rows do not add up to its closing balance', () => {
    expect(() =>
      parseTPBankStatementFromText(
        statement({ previous: 1_000_000, closing: 999_999 }, [PAYMENT, PURCHASE, SPEND_END, FEES_END]),
      ),
    ).toThrow(/do not reconcile/);
  });

  it('rejects rows that no section line closes', () => {
    expect(() =>
      parseTPBankStatementFromText(statement({ previous: 0, closing: 300_000 }, [PURCHASE])),
    ).toThrow(/section/);
  });
});

describe('TPBank installment plans paid off early', () => {
  // The remaining balance is listed among purchases, with the original price
  // beside the smaller amount charged.
  const PAYOFF = '05/01/2026 03/12/2026 SHOP A VND 1.200.000 700.000';

  it('count as installments, not as a new purchase', () => {
    const { totals, transactions } = parseTPBankStatementFromText(
      statement({ previous: 0, closing: 1_010_000 }, [PURCHASE, PAYOFF, SPEND_END, FEE, FEES_END]),
    );
    expect(totals).toMatchObject({ totalSpend: 300_000, totalInstallments: 700_000, totalFeesAndInterest: 10_000 });
    expect(transactions.find((t) => t.description === 'SHOP A')).toMatchObject({
      category: 'Installments', isInstallment: true, amountVnd: 700_000, originalAmount: 1_200_000,
    });
  });

  it('are not confused with a purchase in a foreign currency', () => {
    const { totals } = parseTPBankStatementFromText(
      statement({ previous: 0, closing: 260_000 }, [
        '03/12/2026 05/12/2026 SHOP B USD 10.00 250.000', SPEND_END, FEE, FEES_END,
      ]),
    );
    expect(totals).toMatchObject({ totalSpend: 250_000, totalInstallments: 0 });
  });
});
