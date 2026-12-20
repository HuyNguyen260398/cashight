import { expect, it } from 'vitest';
import type { GcpCostReportRequest } from '@cashight/domain/gcp-cost-explorer';
import { createLocalGcpCostAdapter } from '../gcp-cost';

const timePeriod = { start: '2026-11-29', end: '2026-12-02' };
const request: GcpCostReportRequest = {
  timePeriod, granularity: 'DAILY', metric: 'USAGE_COST', groupBy: 'SERVICE',
  chartStyle: 'STACK', filters: {},
};

it('serves local VND costs unless real is explicitly enabled', async () => {
  const adapter = createLocalGcpCostAdapter({ LOCAL_GCP_COST_EXPLORER: 'true' });
  const result = await adapter.query(request);
  expect(result.currencyOrUnit).toBe('VND');
  expect(result.series.map(({ label }) => label).sort()).toEqual([
    'Compute Engine', 'Kubernetes Engine', 'Networking',
  ]);
  expect(result.periods).toHaveLength(3);
  expect(result.overview).toMatchObject({
    usageCost: '540000', promotionalCredits: '-60000', otherCredits: '-15000', netCost: '465000',
  });
});

it('uses dimension IDs to filter partial months and includes other credits without promotions', async () => {
  const adapter = createLocalGcpCostAdapter({});
  const services = await adapter.listValues({ timePeriod, field: 'service' });
  const service = services.find(({ label }) => label === 'Compute Engine')!.value;
  const report: GcpCostReportRequest = {
    ...request, filters: { service: [service] }, groupBy: 'PROJECT',
    granularity: 'MONTHLY', metric: 'COST_WITHOUT_PROMOTIONS',
  };
  const result = await adapter.query(report);
  expect(result.series).toMatchObject([{ values: ['190000', '95000'], total: '285000' }]);
  await expect(adapter.query({ ...report, groupBy: 'NONE', metric: 'NET_COST' }))
    .resolves.toMatchObject({ series: [{ values: ['150000', '75000'] }] });
  await expect(adapter.query({ ...report, filters: { service: [service], region: [''] } }))
    .resolves.toMatchObject({ overview: null, series: [] });
});

it('requires both dataset and project before enabling BigQuery', async () => {
  const env = { LOCAL_GCP_COST_EXPLORER: 'real' };
  expect(() => createLocalGcpCostAdapter(env)).toThrow('GCP_BILLING_PROJECT');
  expect(() => createLocalGcpCostAdapter({ ...env, GCP_BILLING_PROJECT: 'example-project' }))
    .toThrow('GCP_BILLING_DATASET');
  const { GcpCostAdapter } = await import('../../../backend/server/gcp-cost-explorer-api/adapter');
  expect(createLocalGcpCostAdapter({
    ...env, GCP_BILLING_PROJECT: 'example-project', GCP_BILLING_DATASET: 'billing',
  })).toBeInstanceOf(GcpCostAdapter);
});
