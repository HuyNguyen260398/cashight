import { expect, it, vi } from 'vitest';
import type { GcpCostReportRequest } from '@cashight/domain/gcp-cost-explorer';
import { createBigQueryWarehouse, GcpCostAdapter, type BillingWarehouse } from '../server/gcp-cost-explorer-api/adapter';
import { buildCostSql } from '../server/gcp-cost-explorer-api/sql';

const table = 'gcp_billing_export_v1_000000_AAAAAA_111111';
const coverage = { first_available_day: '2026-11-01', exported_through: '2026-12-01T11:00:00Z', currency: 'USD' };
const request: GcpCostReportRequest = {
  timePeriod: { start: '2026-11-30', end: '2026-12-02' }, metric: 'USAGE_COST',
  granularity: 'DAILY', groupBy: 'SERVICE', filters: {}, chartStyle: 'BAR',
};
const row = { day: '2026-11-30', group_key: 'a', group_label: 'Compute', currency: 'USD',
  cost: '100.1', promo: '-60.05', other: '-40.05' };
const small = { ...row, cost: '0.2', promo: '0', other: '0' };

function setup(rows: Record<string, unknown>[] = [], metadata: Record<string, unknown> = coverage) {
  const listTables = vi.fn<BillingWarehouse['listTables']>().mockResolvedValue([
    table, table.replace('export_', 'export_resource_'),
  ]);
  const run = vi.fn<BillingWarehouse['run']>(async (sql) => sql.includes('exported_through') ? [metadata] : rows);
  const adapter = new GcpCostAdapter({
    projectId: 'my-project', datasetId: 'billing', warehouse: { listTables, run },
    now: () => new Date('2026-12-02T20:00:00Z'),
  });
  return { adapter, run, listTables };
}

it('retries discovery after misses and remembers only the standard export', async () => {
  const { adapter, run, listTables } = setup();
  listTables.mockResolvedValueOnce([]).mockResolvedValueOnce(['cloud_pricing_export']);
  for (let i = 0; i < 2; i++) {
    await expect(adapter.query(request)).rejects.toMatchObject({ code: 'GCP_BILLING_EXPORT_NOT_READY' });
  }
  await adapter.query(request);
  await adapter.query(request);
  expect(listTables).toHaveBeenCalledTimes(3);
  for (const [sql] of run.mock.calls) expect(sql).toContain('my-project.billing.' + table);
});

it('distinguishes empty export from empty range', async () => {
  await expect(setup([], { exported_through: null }).adapter.query(request))
    .rejects.toMatchObject({ code: 'GCP_BILLING_EXPORT_NOT_READY' });
  expect(await setup().adapter.query(request)).toMatchObject({
    overview: null, series: [], breakdown: [], asOf: coverage.exported_through,
    firstAvailableDay: coverage.first_available_day, currencyOrUnit: 'USD',
  });
});

it('rejects ambiguous exports and mixed currencies', async () => {
  const { adapter, listTables } = setup();
  listTables.mockResolvedValue([table, table.replace('111111', '222222')]);
  const failure = { code: 'GCP_COST_QUERY_FAILED', retryable: false };
  await expect(adapter.query(request)).rejects.toMatchObject(failure);
  await expect(setup([row, { ...small, currency: 'VND' }]).adapter.query(request)).rejects.toMatchObject(failure);
});

it('binds filter values including the unassigned project', () => {
  const filters = { service: ["x' OR 1=1 --"], project: [''] };
  const { query, params } = buildCostSql('p.d.t', { ...request, filters });
  expect(query).not.toContain('OR 1=1');
  expect(params).toMatchObject({ ...filters, ...request.timePeriod });
  expect(query).toContain('UNNEST(@project)');
  expect(query).toContain('America/Los_Angeles');
});

it('binds the range and labels unassigned regions for the bounded dimension query', async () => {
  const items = [{ value: '', label: 'No region' }];
  const { adapter, run } = setup(items);
  expect(await adapter.listValues({ field: 'region', timePeriod: request.timePeriod })).toEqual(items);
  expect(run).toHaveBeenCalledWith(expect.stringContaining('No region'), request.timePeriod, expect.any(Number));
  expect(run).toHaveBeenCalledWith(expect.stringContaining('LIMIT 1000'), request.timePeriod, expect.any(Number));
});

it.each([
  ['USAGE_COST', '100.3', '50.15'],
  ['COST_WITHOUT_PROMOTIONS', '60.25', '30.125'],
  ['NET_COST', '0.2', '0.1'],
] as const)('computes exact credits and zero fills for %s', async (metric, total, average) => {
  const result = await setup([row, small]).adapter.query({ ...request, metric });
  expect(result.overview).toEqual({
    usageCost: '100.3', promotionalCredits: '-60.05', otherCredits: '-40.05', netCost: '0.2', average,
  });
  expect(result.series).toEqual([{ key: 'a', label: 'Compute', total, values: [total, '0'] }]);
  expect(result.estimated).toBe(true);
});

it.each([
  ['DAILY', '2026-11-28', '50.15'],
  ['MONTHLY', '2026-10-01', '50.15'],
] as const)('averages %s cost only over periods with billing coverage', async (granularity, start, average) => {
  const result = await setup([row, small], { ...coverage, first_available_day: '2026-11-30' })
    .adapter.query({ ...request, granularity, timePeriod: { ...request.timePeriod, start } });
  expect(result.overview?.average).toBe(average);
});

it('rolls days into partial months', async () => {
  const result = await setup([row, { ...small, day: '2026-11-29' }, { ...small, day: '2026-12-01' }])
    .adapter.query({ ...request, granularity: 'MONTHLY', timePeriod: { ...request.timePeriod, start: '2026-11-28' } });
  expect(result.series[0].values).toEqual(['100.3', '0.2']);
});

it('keeps the largest nine by magnitude, combining the remainder only for the chart', async () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({
    ...small, group_key: String(i), group_label: 'Group ' + i, cost: i ? String(i) : '-500',
  }));
  const result = await setup(rows).adapter.query(request);
  expect(result.breakdown).toHaveLength(11);
  expect(result.series.map(s => s.total)).toEqual(['-500', '10', '9', '8', '7', '6', '5', '4', '3', '3']);
  expect(result.series[9]).toMatchObject({ label: 'Other', values: ['3', '0'] });
});

it.each([
  [403, 'GCP_COST_ACCESS_DENIED', false],
  [404, 'GCP_BILLING_EXPORT_NOT_READY', false],
  [429, 'GCP_COST_QUERY_FAILED', true],
  [503, 'GCP_COST_QUERY_FAILED', true],
  ['ETIMEDOUT', 'GCP_COST_QUERY_FAILED', true],
  [400, 'GCP_COST_QUERY_FAILED', false],
] as const)('sanitizes Google error %s', async (status, code, retryable) => {
  const { adapter, run } = setup();
  run.mockRejectedValue(Object.assign(new Error(table), { code: status }));
  await expect(adapter.query(request)).rejects.toMatchObject({
    code, retryable, message: expect.not.stringContaining(table),
  });
});

it('uses Other from the tenth group onward', async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ ...small, group_key: String(i) }));
  expect((await setup(rows).adapter.query(request)).series[9].label).toBe('Other');
});

const queryJob = vi.hoisted(() => vi.fn());
vi.mock('@google-cloud/bigquery', () => ({
  BigQuery: class {
    query = queryJob;
  },
}));

it('limits BigQuery spend and stops waiting for an unresponsive job', async () => {
  vi.useFakeTimers();
  try {
    queryJob.mockReturnValueOnce(new Promise(() => {}));
    const warehouse = createBigQueryWarehouse({ projectId: 'my-project', datasetId: 'billing' });
    const rejection = expect(warehouse.run('SELECT 1', {})).rejects.toMatchObject({
      code: 'GCP_COST_QUERY_FAILED', retryable: true,
    });
    expect(queryJob).toHaveBeenCalledWith(expect.objectContaining({
      location: 'US', maximumBytesBilled: '1073741824', jobTimeoutMs: 20_000,
    }));
    await vi.advanceTimersByTimeAsync(20_000);
    await rejection;
  } finally {
    vi.useRealTimers();
  }
});

it('shares a single 20 second deadline across discovery and SQL', async () => {
  vi.useFakeTimers();
  try {
    const { adapter, listTables, run } = setup();
    listTables.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve([table]), 15_000)));
    run.mockImplementation(() => new Promise(() => {}));
    const outcome = adapter.query(request).catch(error => error);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls.map(call => call[2])).toEqual([5000, 5000]);
    expect(await Promise.race([outcome, Promise.resolve('still pending')])).toMatchObject({
      code: 'GCP_COST_QUERY_FAILED', retryable: true,
    });
  } finally {
    vi.useRealTimers();
  }
});
