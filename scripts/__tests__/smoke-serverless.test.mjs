import { describe, expect, it } from 'vitest';

import {
  buildHistoricalCostExplorerRequest,
  inspectAwsInvoiceSmokeResponses,
  inspectCostExplorerSmokeResponses,
  requireNativeAccessToken,
} from '../smoke-serverless.mjs';

function response(status, body) {
  return { status, body: JSON.stringify(body) };
}

function queryResponse(source, total, extra = {}) {
  return response(200, {
    digest: 'a'.repeat(64),
    result: {
      source,
      asOf: '2026-08-10T00:00:00.000Z',
      currencyOrUnit: 'USD',
      estimated: false,
      overview: { total, average: total },
      periods: [
        { start: '2026-07-01', end: '2026-08-01', estimated: false },
      ],
      series: [],
      breakdown: [],
      comparisonDrivers: [],
      pageCount: 1,
      ...extra,
    },
  });
}

describe('serverless Cost Explorer smoke validation', () => {
  it('requires native authentication when production smoke mode is enabled', () => {
    expect(() => requireNativeAccessToken('', true)).toThrow(
      'SMOKE_NATIVE_ACCESS_TOKEN is required',
    );
    expect(requireNativeAccessToken('short-lived-native-token', true)).toBe(
      'short-lived-native-token',
    );
    expect(requireNativeAccessToken('', false)).toBe('');
  });

  it('builds one bounded closed-month service query', () => {
    expect(
      buildHistoricalCostExplorerRequest(
        new Date('2026-08-10T12:00:00.000Z'),
      ),
    ).toEqual({
      mode: 'STANDARD',
      timePeriod: { start: '2026-07-01', end: '2026-08-01' },
      granularity: 'MONTHLY',
      metric: 'UnblendedCost',
      groupBy: [{ type: 'DIMENSION', key: 'SERVICE' }],
      chartStyle: 'STACK',
      showForecast: false,
      showOnlyUntagged: false,
      showOnlyUncategorized: false,
    });
  });

  it('accepts AWS then CACHE responses with identical totals and safe fields', () => {
    expect(
      inspectCostExplorerSmokeResponses(
        queryResponse('AWS', '12.34'),
        queryResponse('CACHE', '12.34'),
        'short-lived-native-token',
      ),
    ).toEqual({ status: 'PASSED', total: '12.34' });
  });

  it('returns an explicit environment skip when Cost Explorer is disabled', () => {
    expect(
      inspectCostExplorerSmokeResponses(
        response(424, {
          error: {
            code: 'COST_EXPLORER_DISABLED',
            message: 'AWS Cost Explorer is not enabled.',
          },
        }),
        undefined,
        'short-lived-native-token',
      ),
    ).toEqual({
      status: 'SKIPPED',
      reason: 'AWS Cost Explorer is not enabled in the target account.',
    });
  });

  // Clusters share the cost cache, so after the first cluster's check the
  // second one is answered from it.
  it('accepts a cached first cost answer only when asked to, and still compares totals', () => {
    const check = (secondTotal, options) =>
      inspectCostExplorerSmokeResponses(
        queryResponse('CACHE', '12.34'),
        queryResponse('CACHE', secondTotal),
        'short-lived-native-token',
        options,
      );
    expect(() => check('12.34')).toThrow('first query source AWS');
    expect(check('12.34', { acceptCachedFirst: true })).toEqual({ status: 'PASSED', total: '12.34' });
    expect(() => check('99.99', { acceptCachedFirst: true })).toThrow('identical overview totals');
  });

  // A SHA-256 hex digest is 64 random hex characters, so a run of twelve
  // decimal digits inside it happens in roughly one digest in six. That run is
  // flanked by letters, not by the separators an account ID sits between.
  it('accepts a hex digest that happens to contain twelve consecutive digits', () => {
    const digest =
      'd40877f3a74a8d08fcf05a4cb6475270077f775d9a8a592732104475a821';
    expect(
      inspectCostExplorerSmokeResponses(
        response(200, { ...JSON.parse(queryResponse('AWS', '12.34').body), digest }),
        response(200, { ...JSON.parse(queryResponse('CACHE', '12.34').body), digest }),
        'short-lived-native-token',
      ),
    ).toEqual({ status: 'PASSED', total: '12.34' });
  });

  it('still rejects an account ID inside an ARN or a bare value', () => {
    for (const leaked of [
      { note: 'arn:aws:iam::123456789012:role/cashight' },
      { note: '123456789012' },
    ]) {
      expect(() =>
        inspectCostExplorerSmokeResponses(
          queryResponse('AWS', '12.34', leaked),
          queryResponse('CACHE', '12.34'),
          'short-lived-native-token',
        ),
      ).toThrow('sensitive fields');
    }
  });

  it('rejects provenance, total, token, account, and request-data leaks', () => {
    expect(() =>
      inspectCostExplorerSmokeResponses(
        queryResponse('CACHE', '12.34'),
        queryResponse('CACHE', '12.34'),
        'short-lived-native-token',
      ),
    ).toThrow('first query source AWS');

    expect(() =>
      inspectCostExplorerSmokeResponses(
        queryResponse('AWS', '12.34'),
        queryResponse('CACHE', '99.99'),
        'short-lived-native-token',
      ),
    ).toThrow('identical overview totals');

    for (const leaked of [
      { accessToken: 'short-lived-native-token' },
      { linkedAccount: '123456789012' },
      { request: { filter: { Tags: { Key: 'Owner', Values: ['Huy'] } } } },
    ]) {
      expect(() =>
        inspectCostExplorerSmokeResponses(
          queryResponse('AWS', '12.34', leaked),
          queryResponse('CACHE', '12.34'),
          'short-lived-native-token',
        ),
      ).toThrow('sensitive fields');
    }
  });
});

function invoiceResponse(status, body) {
  return { status, body: JSON.stringify(body) };
}

describe('serverless AWS invoice smoke validation', () => {
  const succeededJob = invoiceResponse(200, {
    job: {
      state: 'SUCCEEDED',
      yearMonth: '2026-07',
    },
  });
  const dashboard = invoiceResponse(200, {
    dashboard: {
      yearMonth: '2026-07',
      selected: {
        linkedAccounts: [{ accountLast4: '0001' }],
      },
      accountAllocations: [{ accountLast4: '0001', value: 44.2 }],
    },
  });
  const deleted = invoiceResponse(200, {
    yearMonth: '2026-07',
    deleted: true,
  });

  it('accepts success, masked dashboard data, and deletion', () => {
    expect(
      inspectAwsInvoiceSmokeResponses(succeededJob, dashboard, deleted),
    ).toEqual({ status: 'PASSED', yearMonth: '2026-07' });
  });

  it('accepts hex identifiers that happen to contain twelve consecutive digits', () => {
    expect(
      inspectAwsInvoiceSmokeResponses(
        succeededJob,
        invoiceResponse(200, {
          dashboard: {
            ...JSON.parse(dashboard.body).dashboard,
            digest: 'd40877f3a74a8d08fcf05a4cb6475270077f775d9a8a592732104475a821',
          },
        }),
        deleted,
      ),
    ).toEqual({ status: 'PASSED', yearMonth: '2026-07' });
  });

  it('still rejects an account ID inside an ARN', () => {
    expect(() =>
      inspectAwsInvoiceSmokeResponses(
        succeededJob,
        invoiceResponse(200, {
          dashboard: {
            ...JSON.parse(dashboard.body).dashboard,
            note: 'arn:aws:iam::123456789012:role/cashight',
          },
        }),
        deleted,
      ),
    ).toThrow('sensitive');
  });

  it('rejects terminal failures, unmasked IDs, and prohibited fields', () => {
    expect(() =>
      inspectAwsInvoiceSmokeResponses(
        invoiceResponse(200, { job: { state: 'FAILED' } }),
        dashboard,
        deleted,
      ),
    ).toThrow('SUCCEEDED');

    for (const leak of [
      { accountId: '123456789012' },
      { billTo: 'Private customer' },
      { rawText: 'private extraction' },
    ]) {
      expect(() =>
        inspectAwsInvoiceSmokeResponses(
          succeededJob,
          invoiceResponse(200, {
            dashboard: {
              ...JSON.parse(dashboard.body).dashboard,
              ...leak,
            },
          }),
          deleted,
        ),
      ).toThrow('sensitive');
    }
  });
});

describe('AI summary disabled checks', () => {
  const SUMMARY_PATHS = ['/summaries', '/aws/invoices/summary'];

  /** Runs the whole smoke script against a local stub of both hostnames. */
  async function runSmoke({ summaryStatus, env, apiHost }) {
    const { createServer } = await import('node:http');
    const { execFile } = await import('node:child_process');
    const seen = [];
    const server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      seen.push(`host ${req.headers.host}`);
      req.resume();
      req.on('end', () => {
        if (req.method === 'POST' && SUMMARY_PATHS.includes(req.url)) {
          res.writeHead(summaryStatus, { 'Content-Type': 'application/json' });
          res.end('{}');
          return;
        }
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const output = await new Promise((resolve) => {
        execFile(
          process.execPath,
          ['scripts/smoke-serverless.mjs'],
          {
            env: {
              PATH: process.env.PATH,
              APP_URL: base,
              API_URL: apiHost ? `http://${apiHost}:${server.address().port}` : base,
              SMOKE_NATIVE_ACCESS_TOKEN: 'short-lived-native-token',
              ...env,
            },
          },
          (_error, stdout, stderr) => resolve(`${stdout}${stderr}`),
        );
      });
      return { output, seen };
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  it('passes when both summary routes answer 404', async () => {
    const { output, seen } = await runSmoke({
      summaryStatus: 404,
      env: { SMOKE_EXPECT_AI_SUMMARY_DISABLED: 'true' },
    });
    expect(output).toContain('✓ POST /summaries returns 404 (AI summary disabled)');
    expect(output).toContain('✓ POST /aws/invoices/summary returns 404 (AI summary disabled)');
    expect(seen).toContain('POST /summaries');
    expect(seen).toContain('POST /aws/invoices/summary');
  }, 30_000);

  it('fails, naming the check, when a summary route still answers', async () => {
    const { output } = await runSmoke({
      summaryStatus: 200,
      env: { SMOKE_EXPECT_AI_SUMMARY_DISABLED: 'true' },
    });
    expect(output).toContain('✗ POST /summaries returns 404 (AI summary disabled): Expected 404, got 200');
    expect(output).toContain('✗ POST /aws/invoices/summary returns 404 (AI summary disabled)');
  }, 30_000);

  it('sends nothing to the summary routes without the flag', async () => {
    const { output, seen } = await runSmoke({ summaryStatus: 404, env: {} });
    expect(seen.filter((line) => SUMMARY_PATHS.some((p) => line.endsWith(p)))).toEqual([]);
    expect(output).not.toContain('AI summary disabled');
  }, 30_000);

  it('reaches the API through SMOKE_API_CONNECT_TO while keeping its hostname', async () => {
    const { output, seen } = await runSmoke({
      summaryStatus: 404,
      apiHost: 'api.cashight-test.invalid',
      env: { SMOKE_EXPECT_AI_SUMMARY_DISABLED: 'true', SMOKE_API_CONNECT_TO: '127.0.0.1' },
    });
    expect(output).toContain('✓ POST /summaries returns 404 (AI summary disabled)');
    expect(seen.some((line) => line.startsWith('host api.cashight-test.invalid:'))).toBe(true);
  }, 30_000);
});

// gke-release.yaml gates the API in its deploy job and checks the web app
// only after the spa job uploads it; before go-live neither hostname resolves,
// so each scope connects through its own override.
describe('SMOKE_SCOPE and SMOKE_APP_CONNECT_TO', () => {
  const APP_PATHS = ['/', '/signin/', '/upload/', '/statements/', '/aws/cost-explorer/', '/aws/billing-invoice/', '/gcp/cost-explorer/', '/auth/callback/'];

  async function runScoped(env) {
    const { createServer } = await import('node:http');
    const { execFile } = await import('node:child_process');
    const seen = [];
    const server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url} host=${req.headers.host}`);
      req.resume();
      req.on('end', () => {
        if (req.method === 'GET' && APP_PATHS.includes(req.url)) {
          res.writeHead(200, {
            'Content-Type': 'text/html',
            'Content-Security-Policy': "default-src 'self'",
            'X-Content-Type-Options': 'nosniff',
          });
          res.end('<!DOCTYPE html><html></html>');
          return;
        }
        res.writeHead(req.url === '/health' ? 200 : 401, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
      const fill = (value) => value.replaceAll('PORT', String(port));
      const result = await new Promise((resolve) => {
        execFile(
          process.execPath,
          ['scripts/smoke-serverless.mjs'],
          { env: { PATH: process.env.PATH, ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, fill(v)])) } },
          (error, stdout, stderr) => resolve({ code: error ? error.code : 0, output: `${stdout}${stderr}` }),
        );
      });
      return { ...result, seen };
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  it('api scope runs only the API checks and needs no APP_URL', async () => {
    const { code, output, seen } = await runScoped({ SMOKE_SCOPE: 'api', API_URL: 'http://127.0.0.1:PORT' });
    expect(output).toContain('✓ GET /health returns 200');
    expect(output).not.toContain('returns 200 with HTML');
    expect(seen.some((line) => line.startsWith('GET / '))).toBe(false);
    expect(code).toBe(0);
  }, 30_000);

  it('app scope runs only the web app checks, through SMOKE_APP_CONNECT_TO, and needs no API_URL', async () => {
    const { code, output, seen } = await runScoped({
      SMOKE_SCOPE: 'app',
      APP_URL: 'http://cashight-gcp.invalid:PORT',
      SMOKE_APP_CONNECT_TO: '127.0.0.1',
    });
    expect(output).toContain('✓ GET / returns 200 with HTML');
    expect(output).toContain('✓ GET /gcp/cost-explorer/ returns 200 with HTML');
    expect(output).toContain('✓ Static response includes security headers');
    expect(output).not.toContain('/health');
    expect(seen.some((line) => line.includes('/health'))).toBe(false);
    // The hostname still names the server.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((line) => line.includes(' host=cashight-gcp.invalid:'))).toBe(true);
    expect(code).toBe(0);
  }, 30_000);

  it('app scope ignores SMOKE_REQUIRE_NATIVE_AUTH, which only concerns the API', async () => {
    const { code } = await runScoped({
      SMOKE_SCOPE: 'app',
      APP_URL: 'http://cashight-gcp.invalid:PORT',
      SMOKE_APP_CONNECT_TO: '127.0.0.1',
      SMOKE_REQUIRE_NATIVE_AUTH: 'true',
    });
    expect(code).toBe(0);
  }, 30_000);

  it('rejects an unknown scope', async () => {
    const { code, output } = await runScoped({ SMOKE_SCOPE: 'everything', APP_URL: 'http://x', API_URL: 'http://x' });
    expect(code).not.toBe(0);
    expect(output).toContain('SMOKE_SCOPE');
  }, 30_000);
});
