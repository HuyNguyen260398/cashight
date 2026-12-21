import { defineConfig, devices } from '@playwright/test';

const localAppPort = process.env.E2E_APP_PORT ?? '3100';
const localApiPort = process.env.E2E_API_PORT ?? '8887';
const localBaseUrl = `http://localhost:${localAppPort}`;
const localApiUrl = `http://localhost:${localApiPort}`;
const baseURL = process.env.BASE_URL ?? localBaseUrl;
const storageState = process.env.E2E_STORAGE_STATE;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? 'github' : 'list',
  // The e2e app runs under `next dev`, which compiles each route on first
  // visit. On a 2-core GitHub runner that, plus the data load that precedes a
  // page's router.replace, outlasts the 5s/30s defaults; locally it does not.
  timeout: process.env.CI ? 90_000 : 30_000,
  expect: { timeout: process.env.CI ? 20_000 : 5_000 },
  // Phone specs live in mobile.spec.ts and run once per phone profile. The
  // sandbox has no WebKit, so the iPhone profile keeps its viewport, DPR and
  // touch emulation but runs on Chromium.
  projects: [
    { name: 'desktop', testIgnore: /mobile\.spec\.ts$/ },
    { name: 'mobile', testMatch: /mobile\.spec\.ts$/, use: { ...devices['Pixel 7'] } },
    {
      name: 'mobile-iphone',
      testMatch: /mobile\.spec\.ts$/,
      use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' },
    },
  ],
  metadata: {
    e2eUsernameConfigured: Boolean(process.env.E2E_USERNAME),
    e2ePasswordConfigured: Boolean(process.env.E2E_PASSWORD),
  },
  use: {
    baseURL,
    storageState: storageState || undefined,
    trace: 'retain-on-failure',
  },
  webServer: process.env.BASE_URL
    ? undefined
    : [
        {
          // Auth bypass and both fake Cost Explorer adapters are pinned
          // rather than inherited: dev-server.ts reads .env.local, where a
          // developer may have switched on real Cognito sign-in (which would
          // 401 every request, since the app below runs under the bypass) or
          // the real, billable Cost Explorer API (which would replace the
          // fixtures these specs assert on). LOCAL_DATA_DIR keeps the run off the
          // developer's .local-data/ (real statements) and starts it empty, as
          // in CI; specs that need statements fake the API (fixtures/bank-api.ts).
          command: `rm -rf .local-data-e2e && LOCAL_DATA_DIR=.local-data-e2e LOCAL_API_PORT=${localApiPort} LOCAL_ALLOWED_ORIGIN=${localBaseUrl} LOCAL_API_BASE_URL=${localApiUrl} NEXT_PUBLIC_DEV_AUTH_BYPASS=true LOCAL_AWS_COST_EXPLORER=fake LOCAL_GCP_COST_EXPLORER=fake node --import tsx scripts/dev-server.ts`,
          url: `${localApiUrl}/health`,
          reuseExistingServer: false,
          timeout: 120_000,
        },
        {
          command: `NEXT_E2E=1 NEXT_DIST_DIR=.next-e2e NEXT_PUBLIC_DEV_AUTH_BYPASS=true NEXT_PUBLIC_ENABLE_AWS_COST_EXPLORER=true NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER=true NEXT_PUBLIC_ENABLE_AWS_BILLING_INVOICE=true NEXT_PUBLIC_API_BASE_URL=${localApiUrl} NEXT_PUBLIC_COGNITO_AUTHORITY=${localApiUrl}/_oidc NEXT_PUBLIC_COGNITO_CLIENT_ID=e2e-public-client NEXT_PUBLIC_APP_ORIGIN=${localBaseUrl} NODE_OPTIONS=--disable-warning=DEP0205 ./node_modules/.bin/next dev --port ${localAppPort}`,
          url: localBaseUrl,
          reuseExistingServer: false,
          timeout: 120_000,
        },
      ],
});
