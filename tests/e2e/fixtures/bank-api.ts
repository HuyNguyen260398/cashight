import type { Page } from '@playwright/test';
import { DEFAULT_BANK } from '@cashight/domain/banks';

// Specs that render the bank dashboard fake its API with fixed data, so they
// do not depend on whatever statements sit in the developer's .local-data/
// (CI starts with none) and never write to it.
export const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '8887'}`;

const txn = (date: string, description: string, amountVnd: number, category: string) => ({
  date, postingDate: date, description, currency: 'VND', originalAmount: Math.abs(amountVnd),
  amountVnd, category, isInstallment: false, isInternational: false,
});

export const TRANSACTIONS = [
  txn('2026-06-10', 'Grab ride', 85000, 'Transport'),
  txn('2026-06-10', 'Coffee House', 59000, 'Food & Dining'),
  txn('2026-06-09', 'Netflix', 260000, 'Software & Subscriptions'),
  txn('2026-06-09', 'Refund', -120000, 'Other'),
];

export const STATEMENT = {
  statementId: '2026-06-2222', bank: 'VIB', cardLast4: '2222', statementDate: '2026-06-30',
  transactionCount: TRANSACTIONS.length, uploadedAt: '2026-07-01T00:00:00Z', totalSpend: 284000,
};

const BY_CATEGORY = [
  { category: 'Software & Subscriptions', value: 260000, pct: 64.0 },
  { category: 'Transport', value: 85000, pct: 20.9 },
  { category: 'Food & Dining', value: 59000, pct: 14.5 },
];

const TOP_MERCHANTS = [
  { merchant: 'Netflix', value: 260000, category: 'Software & Subscriptions' },
  { merchant: 'Grab ride', value: 85000, category: 'Transport' },
  { merchant: 'Coffee House', value: 59000, category: 'Food & Dining' },
];

/** June 2026 for whichever bank the request names (DEFAULT_BANK when none). */
export async function mockBankApi(page: Page) {
  await page.route(`${API_URL}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204 });
    if (url.pathname === '/statements') return route.fulfill({ json: { items: [STATEMENT], nextCursor: null } });
    if (url.pathname === '/dashboard') {
      return route.fulfill({ json: {
        spec: { type: 'month', year: 2026, month: 6 }, label: 'June 2026', statementCount: 1,
        selectedBank: url.searchParams.get('bank') ?? DEFAULT_BANK, availableBanks: ['TPBank', 'VIB'],
        totals: { totalSpend: 284000, totalInstallments: 0, totalCashback: 0, totalFeesAndInterest: 0 },
        latestStatement: { statementBalance: 284000, statementDate: '2026-06-30' },
        transactions: TRANSACTIONS, byCategory: BY_CATEGORY, topMerchants: TOP_MERCHANTS,
        subPeriods: [], installmentSubPeriods: [],
      } });
    }
    return route.continue();
  });
}
