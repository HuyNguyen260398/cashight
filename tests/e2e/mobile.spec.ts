import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_BANK } from '@cashight/domain/banks';
import { API_URL, mockBankApi, STATEMENT } from './fixtures/bank-api';

// Runs in the `mobile` (Pixel 7) and `mobile-iphone` (iPhone 13) projects.
const tabs = (page: Page) => page.getByRole('navigation', { name: 'Primary' });
const noHorizontalScroll = (page: Page) =>
  expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

test('bottom tabs are visible, the side navigation is gone, and the tabs reach all five pages', async ({ page }) => {
  await mockBankApi(page);
  await page.goto('/aws/billing-invoice/');
  await expect(tabs(page)).toBeVisible();
  await expect(page.locator('[data-testid="console-side-navigation"]')).toHaveCount(0);
  await expect(tabs(page).getByRole('link')).toHaveText(['Banks', 'Statements', 'Upload', 'AWS', 'GCP']);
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

  await tabs(page).getByRole('link', { name: 'GCP' }).click();
  await expect(page.getByRole('heading', { name: 'GCP Cost Explorer' })).toBeVisible();
  await expect(tabs(page).getByRole('link', { name: 'GCP' })).toHaveAttribute('aria-current', 'page');
  await noHorizontalScroll(page);
});

test('the Banks tab keeps ?bank=VIB', async ({ page }) => {
  await mockBankApi(page);
  await page.goto('/?bank=VIB&period=month&year=2026&month=6');
  await expect(page.getByRole('listitem').filter({ hasText: 'Grab ride' })).toBeVisible();
  await expect(tabs(page).getByRole('link', { name: 'Banks' })).toHaveAttribute('href', '/?bank=VIB');

  await tabs(page).getByRole('link', { name: 'Banks' }).click();
  await expect(page).toHaveURL(/bank=VIB/);
  await expect(tabs(page).getByRole('link', { name: 'Banks' })).toHaveAttribute('aria-current', 'page');
});

test('the Statements and Upload tabs stay on the bank being viewed', async ({ page }) => {
  await mockBankApi(page);
  await page.goto('/?bank=VIB&period=month&year=2026&month=6');
  await expect(page.getByRole('listitem').filter({ hasText: 'Grab ride' })).toBeVisible();
  await expect(tabs(page).getByRole('link', { name: 'Statements' })).toHaveAttribute('href', '/?bank=VIB#statement-history');
  await expect(tabs(page).getByRole('link', { name: 'Upload' })).toHaveAttribute('href', '/?bank=VIB#statement-upload');

  await tabs(page).getByRole('link', { name: 'Statements' }).click();
  await expect(page).toHaveURL(/\/\?bank=VIB&period=month&year=2026&month=6#statement-history$/);
  await expect(page.locator('#statement-history')).toBeInViewport();
  await expect(tabs(page).getByRole('link', { name: 'Statements' })).toHaveAttribute('aria-current', 'page');
  await expect(tabs(page).getByRole('link', { name: 'Banks' })).not.toHaveAttribute('aria-current', 'page');
});

test('transactions render as cards grouped by day, and the dashboard does not scroll sideways', async ({ page }) => {
  await mockBankApi(page);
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

test('statement history rows show month and total with 44px buttons on the right', async ({ page }, testInfo) => {
  await mockBankApi(page);
  // 13 months, so the list has a second page. September is the longest month name.
  const items = Array.from({ length: 13 }, (_, index) => {
    const month = `${index < 9 ? 2026 : 2025}-${String(index < 9 ? 9 - index : 21 - index).padStart(2, '0')}`;
    return { ...STATEMENT, statementId: `${month}-2222`, statementDate: `${month}-28`, totalSpend: 123456789 };
  });
  await page.route(`${API_URL}/statements`, (route) => route.fulfill({ json: { items, nextCursor: null } }));
  await page.goto('/?bank=VIB&period=month&year=2026&month=6');

  const history = page.locator('#statement-history');
  const row = history.getByRole('listitem').filter({ hasText: 'September 2026' });
  await expect(row).toHaveText(/^September 2026123\.456\.789\s₫$/);
  const view = row.getByRole('button', { name: 'View September 2026' });
  const remove = row.getByRole('button', { name: 'Delete September 2026' });
  const [rowBox, viewBox, removeBox] = await Promise.all([row.boundingBox(), view.boundingBox(), remove.boundingBox()]);
  for (const box of [viewBox!, removeBox!]) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(Math.abs(viewBox!.y - removeBox!.y)).toBeLessThan(1);
  expect(Math.abs(rowBox!.x + rowBox!.width - removeBox!.x - removeBox!.width)).toBeLessThan(2);
  const next = await history.getByRole('button', { name: 'Next page' }).boundingBox();
  expect(Math.min(next!.width, next!.height)).toBeGreaterThanOrEqual(44);
  await noHorizontalScroll(page);
  for (const dark of [false, true]) {
    await page.evaluate((on) => document.body.classList.toggle('awsui-dark-mode', on), dark);
    await history.screenshot({ path: testInfo.outputPath(`statements-${dark ? 'dark' : 'light'}.png`) });
  }

  await view.click();
  await expect(page).toHaveURL(/bank=VIB&period=month&year=2026&month=9/);
});
