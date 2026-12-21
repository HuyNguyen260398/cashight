import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_BANK } from '@cashight/domain/banks';
import { mockBankApi } from './fixtures/bank-api';

function captureBrowserErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

// Cloudscape renders the side navigation inside AppLayout's navigation
// landmark; breadcrumbs are a separate landmark, so scope by the nav panel.
function sideNav(page: Page) {
  return page.locator('[data-testid="console-side-navigation"]');
}

test.describe('dashboard navigation', () => {
  test('opens Cost Explorer from bare home', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/aws\/cost-explorer\/$/);
    await expect(page.getByRole('heading', { name: 'AWS Cost Explorer' })).toBeVisible();
    await expect(sideNav(page).getByRole('link')).toHaveText([
      'Cost Explorer', 'Billing Invoice', 'Cost Explorer', 'TPB', 'VIB',
    ]);
  });

  test('supports expanded hierarchy, active descendants, and bank query links', async ({
    page,
  }) => {
    const errors = captureBrowserErrors(page);
    await page.goto('/aws/cost-explorer/');

    await expect(page.getByRole('heading', { name: 'AWS Cost Explorer' })).toBeVisible();
    const navigation = sideNav(page);
    for (const group of ['Dashboard', 'AWS budget', 'GCP budget', 'Bank statements']) {
      await expect(navigation.getByRole('button', { name: group })).toHaveAttribute('aria-expanded', 'true');
    }
    await expect(navigation.locator('a[href="/aws/cost-explorer/"]')).toHaveAttribute('aria-current', 'page');
    await expect(navigation.locator('a[href="/gcp/cost-explorer/"]')).not.toHaveAttribute('aria-current', 'page');
    await expect(navigation.getByRole('link', { name: 'TPB' })).toHaveAttribute('href', '/?bank=TPBank');

    await navigation.getByRole('link', { name: 'VIB' }).click();
    await expect(page).toHaveURL(/\?bank=VIB(?:&|$)/);
    await expect(sideNav(page).getByRole('link', { name: 'VIB' })).toHaveAttribute('aria-current', 'page');
    await expect(sideNav(page).getByRole('link', { name: 'TPB' })).not.toHaveAttribute('aria-current', 'page');
    expect(errors).toEqual([]);
  });

  test('closes and reopens the desktop navigation with the keyboard', async ({ page }) => {
    const errors = captureBrowserErrors(page);
    await page.goto('/aws/billing-invoice/');
    await page.getByRole('button', { name: 'Close side navigation' }).click();
    await expect(sideNav(page).getByRole('link', { name: 'Billing Invoice' })).toBeHidden();

    const open = page.getByRole('button', { name: 'Open side navigation' });
    await open.focus();
    await page.keyboard.press('Enter');
    await expect(sideNav(page).getByRole('link', { name: 'Billing Invoice' })).toHaveAttribute('aria-current', 'page');
    expect(errors).toEqual([]);
  });

  test('replaces the side navigation with a bottom tab bar on phones', async ({ page }) => {
    const errors = captureBrowserErrors(page);
    await mockBankApi(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/aws/billing-invoice/');

    const tabs = page.getByRole('navigation', { name: 'Primary' });
    await expect(tabs).toBeVisible();
    await expect(tabs.getByRole('link', { name: 'AWS' })).toHaveAttribute('aria-current', 'page');
    await expect(sideNav(page)).toHaveCount(0);

    // Pages canonicalise their own URL with router.replace once data loads
    // (invoice month, bank period). A tap that lands before that replace is
    // clobbered by it, so wait for each page's settled URL before tapping.
    await expect(page).toHaveURL(/\/aws\/billing-invoice\/\?year=\d+&month=\d+$/);

    // Statements opens the dashboard's history section for the default bank.
    await tabs.getByRole('link', { name: 'Statements' }).click();
    await expect(page).toHaveURL(/\/\?bank=\w+&period=month&year=\d+&month=\d+#statement-history$/);
    await expect(tabs.getByRole('link', { name: 'Statements' })).toHaveAttribute('aria-current', 'page');

    await tabs.getByRole('link', { name: 'Banks' }).click();
    await expect(page).toHaveURL(/\/\?bank=\w+&period=month&year=\d+&month=\d+$/);
    await expect(tabs.getByRole('link', { name: 'Banks' })).toHaveAttribute('aria-current', 'page');
    await expect(tabs.getByRole('link', { name: 'Banks' })).toHaveAttribute('href', `/?bank=${DEFAULT_BANK}`);
    await tabs.getByRole('link', { name: 'AWS' }).click();
    await expect(page).toHaveURL(/\/aws\/cost-explorer\/$/);

    // iOS zooms on focus below 16px; computed style needs a real browser.
    await page.getByText('Report parameters').first().click();
    await expect(textInputFontSize(page)).resolves.toBe('16px');
    expect(errors).toEqual([]);
  });

  test('keeps the side navigation and no tab bar at desktop width', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/aws/billing-invoice/');
    await expect(sideNav(page).getByRole('link', { name: 'Billing Invoice' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Primary' })).toHaveCount(0);
  });

  test('leaves text input size to Cloudscape on desktop', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/aws/cost-explorer/');
    await expect(textInputFontSize(page)).resolves.not.toBe('16px');
  });
});

/** Computed font size of the first visible Cloudscape text input on the page. */
async function textInputFontSize(page: Page): Promise<string> {
  const input = page
    .locator('input:not([type="file"]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"])')
    .locator('visible=true')
    .first();
  await input.waitFor({ state: 'visible' });
  return input.evaluate((el) => getComputedStyle(el).fontSize);
}
