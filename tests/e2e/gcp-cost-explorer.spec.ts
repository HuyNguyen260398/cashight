import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

for (const width of [1440, 390]) {
  test(`GCP reports at ${width}px retain grouping and download cost data`, async ({ page }, testInfo) => {
    const phone = width < 600;
    await page.setViewportSize({ width, height: phone ? 844 : 1000 });
    let queries = 0;
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().endsWith('/gcp/cost-explorer/query')) queries++;
    });
    await page.goto('/gcp/cost-explorer/');
    for (const title of ['Cost and usage overview', 'Cost and usage graph', 'Cost and usage breakdown']) {
      await expect(page.getByRole('heading', { name: title })).toBeVisible();
    }
    await expect(page.getByRole('group', { name: /stacked bar chart/i })).toBeVisible();
    if (phone) {
      const tabs = page.getByRole('navigation', { name: 'Primary' });
      await expect(tabs.getByRole('link')).toHaveCount(5);
      await expect(tabs.getByRole('link', { name: 'GCP' })).toHaveAttribute('aria-current', 'page');
    } else {
      await expect(page.getByTestId('console-side-navigation').locator('a[href="/gcp/cost-explorer/"]'))
        .toHaveAttribute('aria-current', 'page');
    }
    const amounts = page.locator('dl dd > span:first-child');
    await expect(amounts).toHaveCount(5);
    expect(await amounts.evaluateAll(values => values.every(value =>
      value.scrollWidth <= value.clientWidth && value.clientHeight <= parseFloat(getComputedStyle(value).lineHeight) + 1,
    ))).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('gcp.png'), fullPage: true });
    if (phone) await page.getByRole('button', { name: 'Report parameters' }).click();
    await expect(page.getByRole('heading', { name: 'Report parameters', exact: true }).last()).toBeVisible();
    const group = page.getByTestId('Group by');
    await group.getByRole('button').first().click();
    await group.locator('[data-value="REGION"]').first().click();
    const sent = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/gcp/cost-explorer/query'));
    await page.getByRole('button', { name: 'Apply report' }).click();
    expect((await sent).postDataJSON().request.groupBy).toBe('REGION');
    await expect(page).toHaveURL(/group=REGION/);
    await expect(page.getByRole('heading', { name: 'Cost and usage overview' })).toBeInViewport();
    await page.reload();
    await expect(page.getByText('No region', { exact: true }).last()).toBeVisible();
    const before = queries;
    if (phone) {
      await page.getByRole('button', { name: /Chart type Stacked bar/ }).click();
      await page.getByRole('option', { name: /Line/ }).click();
    } else {
      await page.getByRole('toolbar', { name: 'Chart type' }).getByRole('button', { name: 'Line' }).click();
    }
    await expect(page).toHaveURL(/chart=LINE/);
    await expect(page.getByRole('group', { name: /line chart/i })).toBeVisible();
    expect(queries).toBe(before);
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const file = await downloading;
    expect(file.suggestedFilename()).toMatch(/^cashight-gcp-cost-\d{4}-\d\d-\d\d\.csv$/);
    expect(await readFile(await file.path(), 'utf8')).toContain('No region,VND,');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('AWS and GCP reports share the console theme', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/signin/');
  for (const mode of ['light', 'dark']) {
    await page.evaluate(value => {
      localStorage.setItem('cashight.visual-settings', JSON.stringify({ mode: value }));
    }, mode);
    for (const provider of ['aws', 'gcp']) {
      await page.goto('/' + provider + '/cost-explorer/');
      await expect(page.getByRole('heading', { name: 'Cost and usage overview' })).toBeVisible();
      await expect(page.getByRole('group', { name: /bar chart/i })).toBeVisible();
      await expect.poll(() => page.locator('body').evaluate(el =>
        el.classList.contains('awsui-dark-mode'))).toBe(mode === 'dark');
      await page.screenshot({ path: testInfo.outputPath(provider + '-' + mode + '.png') });
    }
  }
});

test('unassigned region survives a reload and a manual refresh', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/gcp/cost-explorer/');
  await expect(page.getByRole('heading', { name: 'Cost and usage overview' })).toBeVisible();
  const filter = page.getByTestId('region-filter');
  await filter.getByRole('button').first().click();
  await page.getByRole('option', { name: /No region/ }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Apply report' }).click();
  await expect(page).toHaveURL(/[?&]region=(&|$)/);
  await page.reload();
  await expect(filter.getByText('No region', { exact: true })).toBeVisible();
  const refreshed = page.waitForRequest(req => req.method() === 'POST' &&
    req.url().endsWith('/gcp/cost-explorer/query') && req.postDataJSON().refresh);
  await page.getByRole('button', { name: 'Refresh from BigQuery' }).click();
  expect((await refreshed).postDataJSON().request.filters.region).toEqual(['']);
  await expect(page.getByText(/Refresh available after/)).toBeVisible();
});
