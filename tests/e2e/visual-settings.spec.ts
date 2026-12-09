import { expect, test } from '@playwright/test';

// Cloudscape defines its theme tokens on <body>; the dark class must land there.
const bodyIsDark = () => document.body.classList.contains('awsui-dark-mode');
const layoutBackground = () => {
  const main = document.querySelector('main') ?? document.body;
  let el: Element | null = main;
  while (el) {
    const bg = getComputedStyle(el).backgroundColor;
    if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
    el = el.parentElement;
  }
  return '';
};

test.describe('visual settings', () => {
  test('switches to dark mode live and keeps it across reloads before hydration', async ({ page }) => {
    await page.goto('/aws/billing-invoice/');
    const nav = page.locator('[data-testid="console-side-navigation"]');
    await expect(nav).toBeVisible();
    const lightBackground = await nav.evaluate((el) => getComputedStyle(el.closest('nav') ?? el).backgroundColor);

    await page.getByRole('button', { name: 'Theme' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Dark' }).click();
    await expect.poll(() => page.evaluate(bodyIsDark)).toBe(true);
    await expect
      .poll(() => nav.evaluate((el) => getComputedStyle(el.closest('nav') ?? el).backgroundColor))
      .not.toBe(lightBackground);

    // The pre-paint script must apply the class before React hydrates.
    await page.reload({ waitUntil: 'domcontentloaded' });
    expect(await page.evaluate(bodyIsDark)).toBe(true);
    expect(await page.evaluate(layoutBackground)).not.toBe('');
  });

  test('offers no density toggle', async ({ page }) => {
    await page.goto('/aws/billing-invoice/');
    await expect(page.getByRole('button', { name: 'Theme' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Density' })).toHaveCount(0);
  });

  test('pages without the console shell follow dark mode too', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('cashight.visual-settings', JSON.stringify({ mode: 'dark' }));
    });
    await page.goto('/signin/');
    await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
    const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(background).not.toBe('rgb(255, 255, 255)');
    expect(background).not.toBe('rgba(0, 0, 0, 0)');
    // Cloudscape's global styles must reach pages outside the shell too. Compare
    // against a shell page rather than naming a font: Cloudscape changes its
    // font stack between releases (Open Sans, then Amazon Ember).
    const font = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
    await page.goto('/aws/billing-invoice/');
    await expect(page.locator('[data-testid="console-side-navigation"]')).toBeVisible();
    const shellFont = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
    expect(font).toBe(shellFont);
    expect(font).not.toMatch(/^(serif|"?Times)/);
  });
});
