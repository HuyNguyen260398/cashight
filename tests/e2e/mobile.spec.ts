import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_BANK } from '@cashight/domain/banks';

// Runs in the `mobile` (Pixel 7) and `mobile-iphone` (iPhone 13) projects.
const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '8887'}`;

const txn = (date: string, description: string, amountVnd: number, category: string) => ({
  date, postingDate: date, description, currency: 'VND', originalAmount: Math.abs(amountVnd),
  amountVnd, category, isInstallment: false, isInternational: false,
});
const TRANSACTIONS = [
  txn('2026-06-10', 'Grab ride', 85000, 'Transport'),
  txn('2026-06-10', 'Coffee House', 59000, 'Food & Dining'),
  txn('2026-06-09', 'Netflix', 260000, 'Software & Subscriptions'),
  txn('2026-06-09', 'Refund', -120000, 'Other'),
];
const STATEMENT = {
  statementId: '2026-06-2222', bank: 'VIB', cardLast4: '2222', statementDate: '2026-06-30',
  transactionCount: TRANSACTIONS.length, uploadedAt: '2026-07-01T00:00:00Z', totalSpend: 284000,
};

async function mockApi(page: Page) {
  await page.route(`${API_URL}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204 });
    if (url.pathname === '/statements') return route.fulfill({ json: { items: [STATEMENT], nextCursor: null } });
    if (url.pathname === '/dashboard') {
      return route.fulfill({ json: {
        spec: { type: 'month', year: 2026, month: 6 }, label: 'June 2026', statementCount: 1,
        selectedBank: 'VIB', availableBanks: ['TPBank', 'VIB'],
        totals: { totalSpend: 284000, totalInstallments: 0, totalCashback: 0, totalFeesAndInterest: 0 },
        latestStatement: { statementBalance: 284000, statementDate: '2026-06-30' },
        transactions: TRANSACTIONS, byCategory: [], topMerchants: [], subPeriods: [], installmentSubPeriods: [],
      } });
    }
    return route.continue();
  });
}

const tabs = (page: Page) => page.getByRole('navigation', { name: 'Primary' });
const noHorizontalScroll = (page: Page) =>
  expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

test('bottom tabs are visible, the side navigation is gone, and the tabs reach all four pages', async ({ page }) => {
  await page.goto('/aws/billing-invoice/');
  await expect(tabs(page)).toBeVisible();
  await expect(page.locator('[data-testid="console-side-navigation"]')).toHaveCount(0);
  await expect(tabs(page).getByRole('link')).toHaveText(['Banks', 'Statements', 'Upload', 'AWS']);
  // Pages canonicalise their URL with router.replace after data loads; a tap
  // before that is overwritten, so wait for each settled URL.
  await expect(page).toHaveURL(/\/aws\/billing-invoice\/\?year=\d+&month=\d+$/);

  await tabs(page).getByRole('link', { name: 'Statements' }).click();
  await expect(page).toHaveURL(/\/\?bank=\w+&period=month&year=\d+&month=\d+#statement-history$/);
  await expect(page.locator('#statement-history')).toBeInViewport();
  await expect(tabs(page).getByRole('link', { name: 'Statements' })).toHaveAttribute('aria-current', 'page');

  await tabs(page).getByRole('link', { name: 'Upload' }).click();
  await expect(page).toHaveURL(/\/\?bank=\w+&period=month&year=\d+&month=\d+#statement-upload$/);
  await expect(page.locator('#statement-upload')).toBeInViewport();
  await expect(tabs(page).getByRole('link', { name: 'Upload' })).toHaveAttribute('aria-current', 'page');

  await tabs(page).getByRole('link', { name: 'AWS' }).click();
  await expect(page).toHaveURL(/\/aws\/cost-explorer\/$/);
  await expect(page.getByRole('heading', { name: 'AWS Cost Explorer' })).toBeVisible();

  await tabs(page).getByRole('link', { name: 'Banks' }).click();
  await expect(page).toHaveURL(new RegExp(`/\\?bank=${DEFAULT_BANK}&period=month`));
  await expect(tabs(page).getByRole('link', { name: 'Banks' })).toHaveAttribute('aria-current', 'page');
});

test('the Banks tab keeps ?bank=VIB', async ({ page }) => {
  await mockApi(page);
  await page.goto('/?bank=VIB&period=month&year=2026&month=6');
  await expect(page.getByText('Grab ride')).toBeVisible();
  await expect(tabs(page).getByRole('link', { name: 'Banks' })).toHaveAttribute('href', '/?bank=VIB');

  await tabs(page).getByRole('link', { name: 'Banks' }).click();
  await expect(page).toHaveURL(/bank=VIB/);
  await expect(tabs(page).getByRole('link', { name: 'Banks' })).toHaveAttribute('aria-current', 'page');
});

test('the Statements and Upload tabs stay on the bank being viewed', async ({ page }) => {
  await mockApi(page);
  await page.goto('/?bank=VIB&period=month&year=2026&month=6');
  await expect(page.getByText('Grab ride')).toBeVisible();
  await expect(tabs(page).getByRole('link', { name: 'Statements' })).toHaveAttribute('href', '/?bank=VIB#statement-history');
  await expect(tabs(page).getByRole('link', { name: 'Upload' })).toHaveAttribute('href', '/?bank=VIB#statement-upload');

  await tabs(page).getByRole('link', { name: 'Statements' }).click();
  await expect(page).toHaveURL(/\/\?bank=VIB&period=month&year=2026&month=6#statement-history$/);
  await expect(page.locator('#statement-history')).toBeInViewport();
  await expect(tabs(page).getByRole('link', { name: 'Statements' })).toHaveAttribute('aria-current', 'page');
  await expect(tabs(page).getByRole('link', { name: 'Banks' })).not.toHaveAttribute('aria-current', 'page');
});

test('transactions render as cards grouped by day, and the dashboard does not scroll sideways', async ({ page }) => {
  await mockApi(page);
  await page.goto('/?bank=VIB&period=month&year=2026&month=6');

  await expect(page.getByRole('heading', { name: 'Wed 10 Jun' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tue 9 Jun' })).toBeVisible();
  await expect(page.getByRole('table', { name: /transactions/i })).toHaveCount(0);
  // Four cards, two under each day header.
  const cards = page.locator('ul > li').filter({ hasText: /Grab ride|Coffee House|Netflix|Refund/ });
  await expect(cards).toHaveCount(4);
  await expect(page.locator('li', { hasText: 'Wed 10 Jun' }).first()).toBeVisible();

  await noHorizontalScroll(page);

  // KPI cards sit in two columns on a phone.
  const overview = page.getByText('Total Spend', { exact: true }).first();
  const statement = page.getByText('Statement Balance', { exact: true }).first();
  await expect(overview).toBeVisible();
  const [a, b] = await Promise.all([overview.boundingBox(), statement.boundingBox()]);
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(4);
  expect(b!.x).toBeGreaterThan(a!.x + 40);
});

test('no page scrolls sideways, and the last content clears the bottom tab bar', async ({ page }) => {
  for (const path of ['/aws/cost-explorer/', '/aws/billing-invoice/', '/upload/']) {
    await page.goto(path);
    await expect(tabs(page)).toBeVisible();
    await noHorizontalScroll(page);
  }
  await page.goto('/aws/cost-explorer/');
  await expect(page.getByRole('heading', { name: 'AWS Cost Explorer' })).toBeVisible();
  await page.getByText('Report parameters').first().click();
  // The report keeps growing while data loads, so re-scroll to the end on each poll.
  await expect
    .poll(async () => {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const barTop = (await tabs(page).boundingBox())!.y;
      const contentBottom = await page.evaluate(() => (document.querySelector('main') ?? document.body).getBoundingClientRect().bottom);
      return contentBottom <= barTop + 2;
    })
    .toBe(true);
});
