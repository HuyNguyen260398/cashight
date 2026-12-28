#!/usr/bin/env node
/**
 * smoke-serverless.mjs
 *
 * Smoke tests for the serverless deployment at next.cashight.nghuy.link and
 * api.cashight.nghuy.link. Baseline checks are unauthenticated. When a short-
 * lived native Cognito access token is supplied, the suite also verifies the
 * server-derived session capabilities response.
 *
 * Required environment variables (each only for the scope that uses it):
 *   APP_URL  — base URL of the frontend (e.g. https://next.cashight.nghuy.link)
 *   API_URL  — base URL of the API    (e.g. https://api.cashight.nghuy.link)
 *
 * Optional environment variables:
 *   SMOKE_NATIVE_ACCESS_TOKEN — short-lived Cognito-native access token
 *   SMOKE_REQUIRE_NATIVE_AUTH — set to true for production verification
 *   SMOKE_API_CONNECT_TO — connect to this host (e.g. the ALB) for API_URL's
 *     hostname, which still names the server for TLS and the Host header; for
 *     a first deploy, before the API's DNS record exists
 *   SMOKE_APP_CONNECT_TO — the same for APP_URL's hostname (e.g. the
 *     CloudFront domain), before the web app's DNS record exists
 *   SMOKE_EXPECT_AI_SUMMARY_DISABLED — set to true where AI summaries are off
 *     (GKE); with a native token, asserts both summary routes answer 404
 *   SMOKE_ACCEPT_CACHED_COSTS — set to true to accept a cached answer to the
 *     first cost query, for every cluster after the first in one release: they
 *     share the cost cache (release-clusters.sh)
 *   SMOKE_SCOPE — all (default), api or app: run only the API checks or only
 *     the web app checks, for a release that deploys the API and the web app
 *     in separate jobs (gke-release.yaml)
 *
 * Exit 0 = all checks passed
 * Exit 1 = one or more checks failed
 */

import https from 'node:https';
import http from 'node:http';
import { createHash } from 'node:crypto';
import dns from 'node:dns';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const APP_URL = (process.env.APP_URL ?? '').replace(/\/$/, '');
const API_URL = (process.env.API_URL ?? '').replace(/\/$/, '');
const NATIVE_ACCESS_TOKEN = process.env.SMOKE_NATIVE_ACCESS_TOKEN ?? '';
const REQUIRE_NATIVE_AUTH = process.env.SMOKE_REQUIRE_NATIVE_AUTH === 'true';
const AWS_INVOICE_FIXTURE = process.env.AWS_INVOICE_FIXTURE ?? '';
const EXPECT_AI_SUMMARY_DISABLED = process.env.SMOKE_EXPECT_AI_SUMMARY_DISABLED === 'true';
const ACCEPT_CACHED_COSTS = process.env.SMOKE_ACCEPT_CACHED_COSTS === 'true';
const API_CONNECT_TO = process.env.SMOKE_API_CONNECT_TO ?? '';
const APP_CONNECT_TO = process.env.SMOKE_APP_CONNECT_TO ?? '';
const SCOPE = process.env.SMOKE_SCOPE || 'all';

/** The host to connect to for a hostname, when an override applies. */
function connectTarget(hostname) {
  if (API_CONNECT_TO && API_URL && hostname === new URL(API_URL).hostname) return API_CONNECT_TO;
  if (APP_CONNECT_TO && APP_URL && hostname === new URL(APP_URL).hostname) return APP_CONNECT_TO;
  return '';
}

// ── HTTP client ───────────────────────────────────────────────────────────────

function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      url,
      {
        method: options.method ?? 'GET',
        // Send the same identifying header a real HTTP client supplies. It also
        // keeps the smoke request useful if an edge filter is reintroduced.
        headers: { 'User-Agent': 'cashight-smoke-tests/1.0', ...(options.headers ?? {}) },
        timeout: 15000,
        // Resolve the API (or web app) hostname to its SMOKE_*_CONNECT_TO;
        // TLS SNI and the Host header still carry the hostname.
        ...(connectTarget(parsed.hostname)
          ? {
              lookup: (_host, lookupOptions, callback) =>
                dns.lookup(connectTarget(parsed.hostname), lookupOptions, callback),
            }
          : {}),
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body }),
        );
      },
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Request timeout: ${url}`));
    });
    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

// ── Test runner ───────────────────────────────────────────────────────────────

const results = [];

class SmokeSkip extends Error {}

async function check(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    results.push({ name, passed: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof SmokeSkip) {
      console.log(`  - ${name} skipped (${msg})`);
      results.push({ name, passed: false, skipped: true, reason: msg });
      return;
    }
    console.error(`  ✗ ${name}: ${msg}`);
    results.push({ name, passed: false, error: msg });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function requireNativeAccessToken(nativeToken, required) {
  if (required && !nativeToken) {
    throw new Error(
      'SMOKE_NATIVE_ACCESS_TOKEN is required when SMOKE_REQUIRE_NATIVE_AUTH=true',
    );
  }
  return nativeToken;
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

export function buildHistoricalCostExplorerRequest(now = new Date()) {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const start = new Date(
    Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 1, 1),
  );
  return {
    mode: 'STANDARD',
    timePeriod: { start: isoDate(start), end: isoDate(end) },
    granularity: 'MONTHLY',
    metric: 'UnblendedCost',
    groupBy: [{ type: 'DIMENSION', key: 'SERVICE' }],
    chartStyle: 'STACK',
    showForecast: false,
    showOnlyUntagged: false,
    showOnlyUncategorized: false,
  };
}

function parsedBody(response, label) {
  try {
    return JSON.parse(response.body);
  } catch {
    throw new Error(`${label} did not return JSON`);
  }
}

function costExplorerDisabledReason(response) {
  if (response.status !== 424) return null;
  const body = parsedBody(response, 'Cost Explorer query');
  return body?.error?.code === 'COST_EXPLORER_DISABLED'
    ? 'AWS Cost Explorer is not enabled in the target account.'
    : null;
}

// An AWS account ID is twelve digits standing on their own or between
// separators (arn:aws:iam::123456789012:role/x). Letters on either side mean
// the digits are part of something else, such as the hex digest every Cost
// Explorer response carries, where a twelve-digit run appears by chance in
// about one digest in six.
const ACCOUNT_ID_PATTERN = /(?:^|[^0-9A-Za-z])\d{12}(?:[^0-9A-Za-z]|$)/;

function containsSensitiveCostData(value, nativeToken) {
  const sensitiveKeys = new Set([
    'accesstoken',
    'token',
    'credentials',
    'secret',
    'password',
    'accesskey',
    'secretaccesskey',
    'accountid',
    'linkedaccount',
    'billingviewarn',
    'request',
    'filter',
  ]);
  const visit = (current) => {
    if (typeof current === 'string') {
      return (
        (nativeToken.length > 0 && current.includes(nativeToken)) ||
        ACCOUNT_ID_PATTERN.test(current)
      );
    }
    if (Array.isArray(current)) return current.some(visit);
    if (!current || typeof current !== 'object') return false;
    return Object.entries(current).some(([key, child]) => {
      const normalized = key.toLowerCase().replace(/[^a-z]/g, '');
      return sensitiveKeys.has(normalized) || visit(child);
    });
  };
  return visit(value);
}

export function inspectCostExplorerSmokeResponses(
  firstResponse,
  secondResponse,
  nativeToken,
  { acceptCachedFirst = false } = {},
) {
  const disabledReason = costExplorerDisabledReason(firstResponse);
  if (disabledReason) return { status: 'SKIPPED', reason: disabledReason };

  assert(firstResponse.status === 200, `Expected first query 200, got ${firstResponse.status}`);
  assert(secondResponse, 'Expected a second Cost Explorer query response');
  assert(secondResponse.status === 200, `Expected second query 200, got ${secondResponse.status}`);

  const first = parsedBody(firstResponse, 'First Cost Explorer query');
  const second = parsedBody(secondResponse, 'Second Cost Explorer query');
  assert(
    !containsSensitiveCostData(first, nativeToken) &&
      !containsSensitiveCostData(second, nativeToken),
    'Cost Explorer responses contained sensitive fields',
  );
  assert(
    first?.result?.source === 'AWS' || (acceptCachedFirst && first?.result?.source === 'CACHE'),
    'Expected first query source AWS',
  );
  assert(second?.result?.source === 'CACHE', 'Expected second query source CACHE');
  const firstTotal = first?.result?.overview?.total;
  const secondTotal = second?.result?.overview?.total;
  assert(
    typeof firstTotal === 'string' && firstTotal === secondTotal,
    'Expected identical overview totals',
  );
  return { status: 'PASSED', total: firstTotal };
}

const PROHIBITED_INVOICE_KEYS = new Set([
  'billto',
  'address',
  'invoicenumber',
  'accountid',
  'accountlabel',
  'rawtext',
]);

function containsSensitiveInvoiceData(value) {
  if (typeof value === 'string') {
    return (
      ACCOUNT_ID_PATTERN.test(value) ||
      /https?:\/\/[^\s"']*(?:aws-invoices|X-Amz-(?:Credential|Signature|Security-Token))/i.test(value)
    );
  }
  if (Array.isArray(value)) return value.some(containsSensitiveInvoiceData);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) => {
    const normalized = key.toLowerCase().replace(/[^a-z]/g, '');
    return PROHIBITED_INVOICE_KEYS.has(normalized) || containsSensitiveInvoiceData(child);
  });
}

export function inspectAwsInvoiceSmokeResponses(
  jobResponse,
  dashboardResponse,
  deleteResponse,
) {
  assert(jobResponse.status === 200, `Expected invoice job 200, got ${jobResponse.status}`);
  const jobBody = parsedBody(jobResponse, 'Invoice upload job');
  assert(jobBody?.job?.state === 'SUCCEEDED', 'Expected invoice job state SUCCEEDED');
  assert(/^\d{4}-(0[1-9]|1[0-2])$/.test(jobBody.job.yearMonth), 'Expected invoice job yearMonth');

  assert(dashboardResponse.status === 200, `Expected invoice dashboard 200, got ${dashboardResponse.status}`);
  const dashboardBody = parsedBody(dashboardResponse, 'Invoice dashboard');
  assert(dashboardBody?.dashboard?.yearMonth === jobBody.job.yearMonth, 'Expected dashboard for uploaded month');
  assert(!containsSensitiveInvoiceData(dashboardBody), 'Invoice dashboard contained sensitive fields');
  const linkedAccounts = dashboardBody?.dashboard?.selected?.linkedAccounts;
  const allocations = dashboardBody?.dashboard?.accountAllocations;
  assert(Array.isArray(linkedAccounts) && linkedAccounts.length > 0, 'Expected linked-account rows');
  assert(Array.isArray(allocations) && allocations.length > 0, 'Expected account allocations');
  assert(
    [...linkedAccounts, ...allocations].every((item) => /^\d{4}$/.test(item.accountLast4)),
    'Expected masked account IDs ending in four digits',
  );

  assert(deleteResponse.status === 200, `Expected invoice delete 200, got ${deleteResponse.status}`);
  const deleteBody = parsedBody(deleteResponse, 'Invoice delete');
  assert(
    deleteBody?.deleted === true && deleteBody.yearMonth === jobBody.job.yearMonth,
    'Expected uploaded invoice deletion confirmation',
  );
  assert(!containsSensitiveInvoiceData(deleteBody), 'Invoice delete response contained sensitive fields');
  return { status: 'PASSED', yearMonth: jobBody.job.yearMonth };
}

async function runAwsInvoiceSmoke(fixturePath, nativeToken) {
  const pdf = await readFile(fixturePath);
  const sha256 = createHash('sha256').update(pdf).digest('hex');
  const headers = {
    Authorization: `Bearer ${nativeToken}`,
    'Content-Type': 'application/json',
  };
  const createResponse = await request(`${API_URL}/aws/invoices/uploads`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      fileName: path.basename(fixturePath),
      contentType: 'application/pdf',
      size: pdf.length,
      sha256,
      force: true,
    }),
  });
  assert(createResponse.status === 200, `Expected invoice upload creation 200, got ${createResponse.status}`);
  const created = parsedBody(createResponse, 'Invoice upload creation');
  assert(created?.job?.jobId && created?.upload?.url, 'Invoice upload creation omitted job or URL');

  const putResponse = await request(created.upload.url, {
    method: created.upload.method ?? 'PUT',
    headers: created.upload.headers,
    body: pdf,
  });
  assert(putResponse.status >= 200 && putResponse.status < 300, `Expected invoice PDF PUT success, got ${putResponse.status}`);

  let jobResponse;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    jobResponse = await request(
      `${API_URL}/aws/invoices/uploads/${encodeURIComponent(created.job.jobId)}`,
      { headers: { Authorization: `Bearer ${nativeToken}` } },
    );
    if (jobResponse.status !== 200) break;
    const state = parsedBody(jobResponse, 'Invoice upload job')?.job?.state;
    if (!['PENDING_UPLOAD', 'PROCESSING'].includes(state)) break;
  }
  assert(jobResponse, 'Invoice upload job did not return a terminal response');
  const jobBody = parsedBody(jobResponse, 'Invoice upload job');
  const yearMonth = jobBody?.job?.yearMonth;
  assert(yearMonth, `Invoice upload ended in ${jobBody?.job?.state ?? 'unknown'} state`);

  const dashboardResponse = await request(
    `${API_URL}/aws/invoices/dashboard?yearMonth=${encodeURIComponent(yearMonth)}`,
    { headers: { Authorization: `Bearer ${nativeToken}` } },
  );
  const deleteResponse = await request(
    `${API_URL}/aws/invoices/${encodeURIComponent(yearMonth)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${nativeToken}` },
    },
  );
  return inspectAwsInvoiceSmokeResponses(jobResponse, dashboardResponse, deleteResponse);
}

// ── Smoke tests ───────────────────────────────────────────────────────────────

// ── API checks ────────────────────────────────────────────────────────────────

async function apiChecks() {
  // API health
  await check('GET /health returns 200', async () => {
    const res = await request(`${API_URL}/health`);
    assert(res.status === 200, `Expected 200, got ${res.status}`);
  });

  // Unauthenticated API calls are rejected
  await check('GET /statements without auth returns 401', async () => {
    const res = await request(`${API_URL}/statements`);
    assert(
      res.status === 401,
      `Expected 401, got ${res.status}`,
    );
  });

  await check('GET /dashboard without auth returns 401', async () => {
    const res = await request(`${API_URL}/dashboard`);
    assert(res.status === 401, `Expected 401, got ${res.status}`);
  });

  await check('GET /session/capabilities without auth returns 401', async () => {
    const res = await request(`${API_URL}/session/capabilities`);
    assert(res.status === 401, `Expected 401, got ${res.status}`);
  });

  if (NATIVE_ACCESS_TOKEN) {
    await check(
      'GET /session/capabilities returns native AWS capability only',
      async () => {
        const res = await request(`${API_URL}/session/capabilities`, {
          headers: { Authorization: `Bearer ${NATIVE_ACCESS_TOKEN}` },
        });
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        const body = JSON.parse(res.body);
        assert(
          JSON.stringify(Object.keys(body).sort()) ===
            JSON.stringify(['canViewAwsCosts']),
          'Capabilities response contained unexpected keys',
        );
        assert(
          body.canViewAwsCosts === true,
          'Native session must receive canViewAwsCosts: true',
        );
      },
    );

    await check(
      'Cost Explorer bounded query returns AWS then identical CACHE totals',
      async () => {
        const reportRequest = buildHistoricalCostExplorerRequest();
        const headers = {
          Authorization: `Bearer ${NATIVE_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        };
        const first = await request(`${API_URL}/aws/cost-explorer/query`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ request: reportRequest, refresh: true }),
        });
        const disabledReason = costExplorerDisabledReason(first);
        if (disabledReason) throw new SmokeSkip(disabledReason);
        const second = await request(`${API_URL}/aws/cost-explorer/query`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ request: reportRequest, refresh: false }),
        });
        inspectCostExplorerSmokeResponses(
          first,
          second,
          NATIVE_ACCESS_TOKEN,
          { acceptCachedFirst: ACCEPT_CACHED_COSTS },
        );
      },
    );

    if (EXPECT_AI_SUMMARY_DISABLED) {
      // Authenticated, so a 404 means "route not registered", not "rejected".
      for (const route of ['/summaries', '/aws/invoices/summary']) {
        await check(`POST ${route} returns 404 (AI summary disabled)`, async () => {
          const res = await request(`${API_URL}${route}`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${NATIVE_ACCESS_TOKEN}`,
              'Content-Type': 'application/json',
            },
            body: '{}',
          });
          assert(res.status === 404, `Expected 404, got ${res.status}`);
        });
      }
    }
  } else {
    console.log(
      '  - authenticated capabilities check skipped (SMOKE_NATIVE_ACCESS_TOKEN not set)',
    );
    console.log(
      '  - authenticated Cost Explorer check skipped (SMOKE_NATIVE_ACCESS_TOKEN not set)',
    );
  }

  await check('POST /uploads without auth returns 401', async () => {
    const res = await request(`${API_URL}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert(res.status === 401, `Expected 401, got ${res.status}`);
  });

  await check('GET /aws/invoices without auth returns 401', async () => {
    const res = await request(`${API_URL}/aws/invoices`);
    assert(res.status === 401, `Expected 401, got ${res.status}`);
  });

  await check('POST /aws/invoices/uploads without auth returns 401', async () => {
    const res = await request(`${API_URL}/aws/invoices/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert(res.status === 401, `Expected 401, got ${res.status}`);
  });

  if (NATIVE_ACCESS_TOKEN && AWS_INVOICE_FIXTURE) {
    await check('AWS invoice synthetic fixture processes, masks, and deletes', async () => {
      await runAwsInvoiceSmoke(AWS_INVOICE_FIXTURE, NATIVE_ACCESS_TOKEN);
    });
  } else {
    console.log(
      '  - authenticated AWS invoice fixture check skipped (SMOKE_NATIVE_ACCESS_TOKEN or AWS_INVOICE_FIXTURE not set)',
    );
  }
}

// ── Web app checks ────────────────────────────────────────────────────────────

async function appChecks() {
  // Static SPA routes exist and serve HTML
  await check('GET / returns 200 with HTML', async () => {
    const res = await request(`${APP_URL}/`);
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    assert(
      res.body.includes('<!DOCTYPE html') || res.body.includes('<html'),
      'Response is not HTML',
    );
  });

  await check('GET /signin/ returns 200 with HTML', async () => {
    const res = await request(`${APP_URL}/signin/`);
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    assert(
      res.body.includes('<!DOCTYPE html') || res.body.includes('<html'),
      'Response is not HTML',
    );
  });

  await check('GET /upload/ returns 200 with HTML', async () => {
    const res = await request(`${APP_URL}/upload/`);
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    assert(
      res.body.includes('<!DOCTYPE html') || res.body.includes('<html'),
      'Response is not HTML',
    );
  });

  await check('GET /statements/ returns 200 with HTML', async () => {
    const res = await request(`${APP_URL}/statements/`);
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    assert(
      res.body.includes('<!DOCTYPE html') || res.body.includes('<html'),
      'Response is not HTML',
    );
  });

  for (const route of ['/aws/cost-explorer/', '/aws/billing-invoice/', '/gcp/cost-explorer/']) {
    await check(`GET ${route} returns 200 with HTML`, async () => {
      const res = await request(`${APP_URL}${route}`);
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      assert(
        res.body.includes('<!DOCTYPE html') || res.body.includes('<html'),
        'Response is not HTML',
      );
    });
  }

  // Auth deep-link: /auth/callback/ should return HTML (not 404)
  await check('GET /auth/callback/ returns 200 with HTML', async () => {
    const res = await request(`${APP_URL}/auth/callback/`);
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    assert(
      res.body.includes('<!DOCTYPE html') || res.body.includes('<html'),
      'Response is not HTML',
    );
  });

  // Security headers on static responses
  await check('Static response includes security headers', async () => {
    const res = await request(`${APP_URL}/`);
    const headers = res.headers;
    assert(
      headers['x-frame-options'] || headers['content-security-policy'],
      'Missing X-Frame-Options or Content-Security-Policy header',
    );
    assert(
      headers['x-content-type-options'] === 'nosniff',
      'Missing X-Content-Type-Options: nosniff',
    );
  });
}

async function main() {
  if (!['all', 'api', 'app'].includes(SCOPE)) {
    throw new Error(`SMOKE_SCOPE must be all, api or app, not '${SCOPE}'`);
  }
  const runApi = SCOPE !== 'app';
  const runApp = SCOPE !== 'api';
  if (runApp && !APP_URL) throw new Error('APP_URL env var is required');
  if (runApi && !API_URL) throw new Error('API_URL env var is required');
  if (runApi) requireNativeAccessToken(NATIVE_ACCESS_TOKEN, REQUIRE_NATIVE_AUTH);

  console.log(`\nSmoke tests${SCOPE === 'all' ? '' : ` (${SCOPE} only)`}`);
  if (runApp) console.log(`  APP: ${APP_URL}`);
  if (runApi) console.log(`  API: ${API_URL}`);
  console.log('');

  if (runApi) await apiChecks();
  if (runApp) await appChecks();


  // Results
  const passed = results.filter((r) => r.passed).length;
  const skipped = results.filter((r) => r.skipped).length;
  const failed = results.filter((r) => !r.passed && !r.skipped).length;
  console.log(
    `\n${passed}/${results.length - skipped} checks passed${skipped ? ` (${skipped} skipped)` : ''}`,
  );

  if (failed > 0) {
    console.error(`${failed} check(s) failed — deployment is unhealthy`);
    process.exitCode = 1;
  } else {
    console.log('All smoke tests passed');
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((err) => {
    console.error(
      `Smoke test runner failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exitCode = 1;
  });
}
