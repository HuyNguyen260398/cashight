import { expect, it, vi } from 'vitest';
import type { GcpCostResult } from '@cashight/domain/gcp-cost-explorer';
import { createGcpCostApiHandler } from '../server/gcp-cost-explorer-api/handler';
import { GcpCostAdapterError } from '../server/gcp-cost-explorer-api/adapter';
import { createCostCsvStore } from '../shared/cost-csv-export';

const timePeriod = { start: '2026-12-01', end: '2026-12-02' };
const request = {
  timePeriod, metric: 'NET_COST', granularity: 'DAILY', filters: {}, groupBy: 'REGION', chartStyle: 'STACK',
};
const now = () => new Date('2026-12-03T12:00:00Z');
const report: GcpCostResult = {
  source: 'BIGQUERY', asOf: now().toISOString(), firstAvailableDay: timePeriod.start,
  currencyOrUnit: 'VND', estimated: false,
  overview: { usageCost: '5', promotionalCredits: '-6', otherCredits: '0', netCost: '-1', average: '-1' },
  periods: [{ ...timePeriod, estimated: false }], series: [],
  breakdown: [{ groupValues: ['No region'], values: ['-1'], total: '-1', estimated: false }],
};

function setup(authProvider = 'COGNITO') {
  let cached: GcpCostResult | undefined;
  const cache = {
    getCachedCostResult: vi.fn(async () => cached),
    putCachedCostResult: vi.fn(async (_id: string, _digest: string, result: GcpCostResult) => {
      cached = { ...result, source: 'CACHE' };
    }),
    claimManualRefresh: vi.fn(async () => true),
    getManualRefreshCooldown: vi.fn(async () => undefined),
    claimQueryExecution: vi.fn(async () => 'owner' as const),
    releaseQueryExecution: vi.fn(async () => {}),
    waitForCachedCostResult: vi.fn(async () => undefined),
  };
  const adapter = {
    query: vi.fn(async () => report),
    listValues: vi.fn(async () => [{ value: '', label: 'No region' }]),
  };
  const send = vi.fn().mockResolvedValue({});
  const store = createCostCsvStore({ s3: { send }, bucket: 'test', now, presignGet: async () => 'local' });
  const handler = createGcpCostApiHandler({
    adapter, cache, store, now,
    getAuthorizedUser: async () => ({
      PK: 'AUTHZ#user-123', SK: 'PROFILE', active: true, workspaceId: 'primary', authProvider,
      createdAt: now().toISOString(), updatedAt: now().toISOString(),
    }),
  });
  function call(path = 'query', body: unknown = { request }, httpMethod = 'POST') {
    return handler({
      httpMethod, path: '/gcp/cost-explorer/' + path, body: JSON.stringify(body),
      requestContext: { requestId: 'req', authorizer: {
        claims: { sub: 'user-123', username: 'native-user', token_use: 'access', scope: 'cashight/read' },
      } },
    });
  }
  return { call, cache, adapter, send };
}

it.each(['query', 'dimensions', 'export'])('blocks Google before any %s work', async path => {
  const { call, cache, adapter, send } = setup('GOOGLE');
  const response = await call(path);
  expect(response.statusCode).toBe(403);
  expect(JSON.parse(response.body).error.code).toBe('COGNITO_REAUTH_REQUIRED');
  for (const fn of [...Object.values(cache), ...Object.values(adapter), send]) expect(fn).not.toHaveBeenCalled();
});

it('serves the second request from cache and preserves missing dimension values', async () => {
  const { call, adapter } = setup();
  expect(JSON.parse((await call()).body).result.source).toBe('BIGQUERY');
  expect(JSON.parse((await call()).body).result.source).toBe('CACHE');
  expect(adapter.query).toHaveBeenCalledTimes(1);
  expect(JSON.parse((await call('dimensions', { field: 'region', timePeriod })).body))
    .toEqual({ items: [{ value: '', label: 'No region' }] });
});

it('exports signed grouped amounts', async () => {
  const { call, send } = setup();
  expect(JSON.parse((await call('export')).body).fileName).toBe('cashight-gcp-cost-2026-12-03.csv');
  expect(new TextDecoder().decode(send.mock.calls[0][0].input.Body)).toContain('No region,VND,-1,-1');
});

it.each([
  ['GCP_COST_ACCESS_DENIED', 403, false],
  ['GCP_BILLING_EXPORT_NOT_READY', 424, false],
  ['GCP_COST_QUERY_FAILED', 502, true],
  ['GCP_COST_QUERY_FAILED', 502, false],
] as const)('sanitizes %s', async (code, status, retryable) => {
  const { call, adapter } = setup();
  const table = 'gcp_billing_export_v1_000000_AAAAAA_111111';
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    adapter.query.mockRejectedValue(Object.assign(new GcpCostAdapterError(code, retryable), { cause: table }));
    const response = await call();
    expect(response.statusCode).toBe(status);
    expect(JSON.parse(response.body).error.code).toBe(code);
    expect(Boolean(JSON.parse(response.body).error.retryable)).toBe(retryable);
    expect(response.body).not.toContain(table);
    expect(spy).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});

it('rejects invalid paths, methods and bodies before execution', async () => {
  const { call, adapter } = setup();
  expect((await call('other')).statusCode).toBe(404);
  expect((await call('query', {}, 'GET')).statusCode).toBe(405);
  expect((await call('query', { request, extra: true })).statusCode).toBe(400);
  expect((await call('export', { request, refresh: true })).statusCode).toBe(400);
  expect(adapter.query).not.toHaveBeenCalled();
});
