import { readFile } from 'node:fs/promises';

import { expect, test, type Page, type Request } from '@playwright/test';

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '8887'}`;

type CostRequest = {
  request: Record<string, unknown>;
  refresh?: boolean;
};

function costApiRequest(page: Page, route: string): Promise<Request> {
  return page.waitForRequest(
    (request) =>
      request.url() === `${API_URL}/aws/cost-explorer/${route}` &&
      request.method() === 'POST',
  );
}

async function applyReport(page: Page, route = 'query'): Promise<CostRequest> {
  const requestPromise = costApiRequest(page, route);
  await page.getByRole('button', { name: 'Apply report' }).click();
  const request = await requestPromise;
  const body = request.postDataJSON() as CostRequest;
  await expect(
    page.getByRole('heading', { name: 'Cost and usage overview' }),
  ).toBeVisible();
  return body;
}

async function chooseFirstFilterValue(page: Page, label: string) {
  await page.getByRole('button', { name: `Choose ${label} values` }).click();
  const value = page.getByText('Example Service 01', { exact: true }).last();
  await expect(value).toBeVisible();
  await value.click();
  await page.getByRole('button', { name: `Close ${label} values` }).click();
}


// Cloudscape selects: the SelectField's data-testid is its label; options carry data-value.
async function chooseOption(page: Page, label: string, value: string) {
  await page.getByTestId(label).getByRole('button').first().click();
  await page.locator(`[data-testid="${label}"] [data-value="${value}"]`).first().click();
}

async function chooseOptionByLabel(page: Page, label: string, text: string) {
  await page.getByTestId(label).getByRole('button').first().click();
  // An already-selected option is announced as "Selected <name>", so match its text.
  await page.getByTestId(label).getByRole('option').filter({ hasText: text }).first().click();
}

async function expectSelected(page: Page, label: string, text: string) {
  await expect(page.getByTestId(label).getByRole('button').first()).toContainText(text);
}

async function fillDate(page: Page, label: string, iso: string) {
  const input = page.getByTestId(label).locator('input');
  await input.fill(iso.replaceAll('-', '/'));
  await input.blur();
}

test.describe('AWS Cost Explorer browser parity', () => {
  test.describe.configure({ mode: 'serial' });

  test('exercises report families, all chart styles, comparison, and URL reload', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/aws/cost-explorer/');

    for (const title of [
      'Cost and usage overview',
      'Cost and usage graph',
      'Cost and usage breakdown',
      'Report parameters',
    ]) {
      await expect(page.getByRole('heading', { name: title })).toBeVisible();
    }
    await expect(page.getByText(/Live AWS data|Cached AWS data/)).toBeVisible();
    await expect(page.getByRole('group', { name: /stacked bar chart/i })).toBeVisible();

    // Overview headline tiles, matching the AWS console panel.
    for (const tile of ['Total cost', 'Average monthly cost', 'Service count']) {
      await expect(page.getByText(tile, { exact: true })).toBeVisible();
    }
    // The breakdown table sits directly under its graph, not below the sidebar,
    // and the parameters panel starts level with the overview above the graph.
    const overviewBox = await page
      .getByRole('heading', { name: 'Cost and usage overview' })
      .boundingBox();
    const graphBox = await page
      .getByRole('heading', { name: 'Cost and usage graph' })
      .boundingBox();
    const breakdownBox = await page
      .getByRole('heading', { name: 'Cost and usage breakdown' })
      .boundingBox();
    const parametersBox = await page
      .getByRole('heading', { name: 'Report parameters' })
      .boundingBox();
    expect(breakdownBox!.y).toBeGreaterThan(graphBox!.y);
    expect(breakdownBox!.x).toBeLessThan(parametersBox!.x);
    expect(parametersBox!.y).toBeLessThan(graphBox!.y);
    expect(Math.abs(parametersBox!.y - overviewBox!.y)).toBeLessThan(24);

    // Collapsing the sidebar widens the report column and restores on demand.
    const parametersPanel = page.getByRole('heading', { name: 'Report parameters' });
    await page.getByRole('button', { name: 'Hide report parameters' }).click();
    await expect(parametersPanel).toBeHidden();
    const widenedGraph = await page
      .getByRole('group', { name: /chart/i })
      .boundingBox();
    await page.getByRole('button', { name: 'Show report parameters' }).click();
    await expect(parametersPanel).toBeVisible();
    const narrowedGraph = await page
      .getByRole('group', { name: /chart/i })
      .boundingBox();
    expect(widenedGraph!.width).toBeGreaterThan(narrowedGraph!.width);

    // The graph's own toggle restyles the chart with no further AWS query.
    const chartType = page.getByRole('toolbar', { name: 'Chart type' });
    let queried = false;
    const countQuery = () => {
      queried = true;
    };
    page.on('request', (request) => {
      if (request.url().includes('/aws/cost-explorer/query')) countQuery();
    });
    await chartType.getByRole('button', { name: 'Line' }).click();
    await expect(page.getByRole('group', { name: /line chart/i })).toBeVisible();
    await expect(page).toHaveURL(/chart=LINE/);
    await chartType.getByRole('button', { name: 'Bar', exact: true }).click();
    await expect(page.getByRole('group', { name: /^Bar chart/i })).toBeVisible();
    await chartType.getByRole('button', { name: 'Stacked bar' }).click();
    await expect(page.getByRole('group', { name: /stacked bar chart/i })).toBeVisible();
    expect(queried).toBe(false);
    // The parameters select follows the toggle.
    await expectSelected(page, 'Chart style', 'Stacked bar');
    await page.getByTestId('Report mode').getByRole('button').first().click();
    await expect(page.getByTestId('Report mode').getByRole('option', { name: 'Resource' })).toBeDisabled();
    await page.keyboard.press('Escape');

    await chooseOption(page, 'Date range', 'CUSTOM');
    await fillDate(page, 'Start date', '2026-04-01');
    await fillDate(page, 'End date', '2026-07-01');
    await chooseOptionByLabel(page, 'Billing view', 'Local primary');
    await chooseOption(page, 'Metric', 'AmortizedCost');
    await chooseOption(page, 'Granularity', 'DAILY');
    await chooseOption(page, 'Chart style', 'BAR');
    await chooseOption(page, 'Group 1 type', 'DIMENSION');
    await chooseOption(page, 'Group 1 key', 'REGION');
    await chooseOption(page, 'Group 2 type', 'TAG');
    await page.getByLabel('Group 2 key').fill('Environment');

    await page.getByRole('button', { name: 'Add filter' }).click();
    await chooseFirstFilterValue(page, 'Service');
    await page.getByRole('button', { name: 'Add filter' }).click();
    await chooseOption(page, 'Filter 2 category', 'TAG');
    await page.getByLabel('Filter 2 key').fill('Owner');
    await chooseFirstFilterValue(page, 'Owner');
    await page.getByRole('button', { name: 'Add filter' }).click();
    await chooseOption(page, 'Filter 3 category', 'COST_CATEGORY');
    await page.getByLabel('Filter 3 key').fill('Team');
    await chooseFirstFilterValue(page, 'Team');
    await page.getByLabel('Show only untagged').click();
    await page.getByLabel('Show only uncategorized').click();

    const barRequest = await applyReport(page);
    expect(barRequest.request).toMatchObject({
      mode: 'STANDARD',
      billingViewArn:
        'arn:aws:billing::000000000000:billingview/local-primary',
      timePeriod: { start: '2026-04-01', end: '2026-07-01' },
      granularity: 'DAILY',
      metric: 'AmortizedCost',
      chartStyle: 'BAR',
      groupBy: [
        { type: 'DIMENSION', key: 'REGION' },
        { type: 'TAG', key: 'Environment' },
      ],
      showOnlyUntagged: true,
      showOnlyUncategorized: true,
    });
    expect(barRequest.request.filter).toEqual({
      And: [
        {
          Dimensions: {
            Key: 'SERVICE',
            Values: ['Example Service 01'],
            MatchOptions: ['EQUALS'],
          },
        },
        {
          Tags: {
            Key: 'Owner',
            Values: ['Example Service 01'],
            MatchOptions: ['EQUALS'],
          },
        },
        {
          CostCategories: {
            Key: 'Team',
            Values: ['Example Service 01'],
            MatchOptions: ['EQUALS'],
          },
        },
      ],
    });
    await expect(page.getByRole('group', { name: /^Bar chart/i })).toBeVisible();

    await chooseOption(page, 'Chart style', 'STACK');
    await applyReport(page);
    await expect(page.getByRole('group', { name: /stacked bar chart/i })).toBeVisible();
    await chooseOption(page, 'Chart style', 'LINE');
    await applyReport(page);
    await expect(page.getByRole('group', { name: /line chart/i })).toBeVisible();

    const reportUrl = page.url();
    await page.reload();
    await expectSelected(page, 'Metric', 'Amortized cost');
    await expectSelected(page, 'Chart style', 'Line');
    await expectSelected(page, 'Group 1 type', 'Dimension');
    await expectSelected(page, 'Group 1 key', 'Region');
    await expectSelected(page, 'Group 2 type', 'Tag');
    await expect(page.getByLabel('Group 2 key')).toHaveValue('Environment');
    await expectSelected(page, 'Filter 1 category', 'Dimension');
    await expectSelected(page, 'Filter 1 dimension', 'Service');
    await expect(
      page.getByRole('button', { name: 'Choose Service values' }),
    ).toContainText('1 selected');
    await expectSelected(page, 'Filter 2 category', 'Tag');
    await expect(page.getByLabel('Filter 2 key')).toHaveValue('Owner');
    await expect(
      page.getByRole('button', { name: 'Choose Owner values' }),
    ).toContainText('1 selected');
    await expectSelected(page, 'Filter 3 category', 'Cost category');
    await expect(page.getByLabel('Filter 3 key')).toHaveValue('Team');
    await expect(
      page.getByRole('button', { name: 'Choose Team values' }),
    ).toContainText('1 selected');
    await expect(page).toHaveURL(reportUrl);

    await page.getByRole('button', { name: 'Reset report' }).click();
    await chooseOption(page, 'Group 1 type', 'NONE');
    await chooseOption(page, 'Chart style', 'BAR');
    await page.getByLabel('Show forecast').click();
    const forecastPromise = costApiRequest(page, 'forecast');
    await applyReport(page);
    await forecastPromise;
    await expect(page.locator('button[data-itemid="forecast"]')).toBeVisible();

    await chooseOption(page, 'Report mode', 'COMPARISON');
    await chooseOption(page, 'Comparison range', 'MONTH_TO_MONTH');
    const comparisonRequest = await applyReport(page, 'comparisons');
    expect(comparisonRequest.request).toMatchObject({
      mode: 'COMPARISON',
      comparisonTimePeriod: expect.any(Object),
      showForecast: false,
    });
    await expect(page.getByText('Cost drivers')).toBeVisible();
    await expect(page.getByText('Example Compute')).toBeVisible();
  });

  test('verifies cache refresh, saved reports, CSV, responsive layout, and keyboard use', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/aws/cost-explorer/');
    await expect(page.getByText(/AWS data|Cached AWS data/)).toBeVisible();

    await applyReport(page);
    await expect(page.getByText('Cached AWS data')).toBeVisible();

    const refreshRequest = costApiRequest(page, 'query');
    const refreshButton = page.getByRole('button', { name: 'Refresh from AWS' });
    await refreshButton.focus();
    await page.keyboard.press('Enter');
    const refreshBody = (await refreshRequest).postDataJSON() as CostRequest;
    expect(refreshBody.refresh).toBe(true);
    await expect(page.getByText('Live AWS data')).toBeVisible();
    await expect(refreshButton).toBeDisabled();
    await expect(page.getByText(/Manual refresh available after/)).toBeVisible();

    const reportName = `E2E parity ${Date.now()}`;
    await page.getByLabel('Report name').fill(reportName);
    await page.getByRole('button', { name: 'Save as new' }).click();
    await expect(page.getByText('Report saved.')).toBeVisible();
    await page.getByLabel('Report name').fill(`${reportName} renamed`);
    await page.getByRole('button', { name: 'Rename report' }).click();
    await expect(page.getByText('Report renamed.')).toBeVisible();

    await page.reload();
    await chooseOptionByLabel(page, 'Saved report', `${reportName} renamed`);
    await page.getByRole('button', { name: 'Load report' }).click();
    await expectSelected(page, 'Metric', 'Unblended cost');

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(
      /^cashight-cost-explorer-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    const downloadPath = await download.path();
    expect(downloadPath).not.toBeNull();
    const csv = await readFile(downloadPath!, 'utf8');
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const rows = csv.slice(1).trim().split('\r\n');
    expect(rows[0]).toMatch(
      /^Group 1,Currency\/Unit,Total,\d{4}-\d{2}-\d{2}/,
    );
    expect(rows[1]).toMatch(/^Example Compute,USD,\d+\.\d{2},/);
    expect(rows[1].split(',')).toHaveLength(rows[0].split(',').length);

    const reportNameInput = page.getByLabel('Report name');
    await reportNameInput.focus();
    await page.keyboard.press('Tab');
    await expect(
      page.getByRole('button', { name: 'Save as new' }),
    ).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(reportNameInput).toBeFocused();

    // Cloudscape legend: activating an item isolates that series.
    const legendItems = page.locator('button[data-itemid]');
    await legendItems.first().focus();
    await page.keyboard.press('Space');
    await expect(legendItems.first()).toHaveAttribute('aria-pressed', 'true');
    await expect(legendItems.nth(1)).toHaveAttribute('aria-pressed', 'false');

    // On a phone the breakdown becomes a card list rather than a table, and
    // the page does not widen.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('desktop-cost-breakdown')).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      .toBe(true);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.getByTestId('desktop-cost-breakdown')).toBeVisible();

    await chooseOptionByLabel(page, 'Saved report', `${reportName} renamed`);
    await page.getByRole('button', { name: 'Delete report' }).click();
    await page.getByRole('button', { name: 'Confirm delete report' }).click();
    await expect(page.getByText('Report deleted.')).toBeVisible();
  });

  test('denies Google capability before cost requests and preserves native re-auth state', async ({
    page,
  }) => {
    let costRequestCount = 0;
    await page.route(`${API_URL}/session/capabilities`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ canViewAwsCosts: false }),
      });
    });
    await page.route(`${API_URL}/aws/cost-explorer/**`, async (route) => {
      costRequestCount += 1;
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'COGNITO_REAUTH_REQUIRED',
            message: 'Native Cognito sign-in is required.',
          },
        }),
      });
    });
    await page.route(`${API_URL}/_oidc/.well-known/openid-configuration`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          issuer: `${API_URL}/_oidc`,
          authorization_endpoint: `${API_URL}/_oidc/authorize`,
          token_endpoint: `${API_URL}/_oidc/token`,
          jwks_uri: `${API_URL}/_oidc/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
        }),
      });
    });

    await page.goto('/aws/cost-explorer/');
    await expect(
      page.getByRole('heading', {
        name: 'Continue with Cognito to view AWS costs',
      }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Cost and usage overview' }),
    ).toHaveCount(0);
    expect(costRequestCount).toBe(0);

    const authorizeRequest = page.waitForRequest(
      (request) => request.url().startsWith(`${API_URL}/_oidc/authorize?`),
    );
    await page.route(`${API_URL}/_oidc/authorize?**`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><title>Fake Cognito authorization</title>',
      });
    });
    await page.getByRole('button', { name: 'Continue with Cognito' }).click();
    const authorizeUrl = new URL((await authorizeRequest).url());
    expect(authorizeUrl.searchParams.has('identity_provider')).toBe(false);

    await page.waitForLoadState('domcontentloaded');
    await page.goto('/aws/cost-explorer/');
    const oidcState = await page.evaluate(() => [
      ...Object.values(window.localStorage),
      ...Object.values(window.sessionStorage),
    ]);
    expect(oidcState.some((value) => value.includes('/aws/cost-explorer/'))).toBe(
      true,
    );
    expect(costRequestCount).toBe(0);
  });

  test('opens report parameters as a right-hand drawer below the sidebar breakpoint', async ({
    page,
  }) => {
    const panel = page.locator('#cost-report-parameters');
    // Phones (< 688px) get an inline expandable section instead (mobile.spec.ts);
    // the drawer serves the tablet band up to the 1280px sidebar breakpoint.
    const viewport = { width: 800, height: 900 };
    // The panel slides, so poll until the transition settles rather than
    // reading the box once and racing the animation.
    const panelLeft = () =>
      expect.poll(async () => {
        const box = await panel.boundingBox();
        return box ? Math.round(box.x) : null;
      });
    const panelRight = () =>
      expect.poll(async () => {
        const box = await panel.boundingBox();
        return box ? Math.round(box.x + box.width) : null;
      });

    await page.setViewportSize(viewport);
    await page.goto('/aws/cost-explorer/');
    await expect(
      page.getByRole('heading', { name: 'Cost and usage overview' }),
    ).toBeVisible();

    // Closed by default: the drawer overlays the report, so opening it unasked
    // would bury the numbers the page exists for.
    await expect(panel).toHaveAttribute('inert', '');
    await panelLeft().toBe(viewport.width);

    await page
      .getByRole('button', { name: 'Show report parameters', exact: true })
      .click();
    await expect(panel).not.toHaveAttribute('inert', /.*/);
    // Flush with the right edge once settled, leaving a strip of scrim to tap.
    await panelRight().toBe(viewport.width);
    const open = await panel.boundingBox();
    expect(open?.x).toBeGreaterThan(0);
    expect(open?.x).toBeLessThan(viewport.width / 2);

    // The drawer sits off-canvas when closed; it must not widen the document.
    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(scrollWidth).toBe(clientWidth);

    await page.keyboard.press('Escape');
    await expect(panel).toHaveAttribute('inert', '');
    await panelLeft().toBe(viewport.width);

    // At the sidebar breakpoint it is a static column again, with no scrim.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/aws/cost-explorer/');
    await expect(page.getByRole('heading', { name: 'Report parameters' })).toBeVisible();
    await expect(panel).not.toHaveAttribute('inert', /.*/);
    expect(await panel.evaluate((el) => getComputedStyle(el).position)).toBe('static');
  });
});
