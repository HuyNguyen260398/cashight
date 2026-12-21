import { expect, it } from 'vitest';
import type { GcpCostReportRequest } from '@cashight/domain/gcp-cost-explorer';
import { defaultGcpCostRequest, parseGcpCostSearch, serializeGcpCostSearch } from '@/frontend/lib/gcp-cost-explorer-url';

const fallback: GcpCostReportRequest = {
  timePeriod: { start: '2026-12-01', end: '2027-01-01' },
  granularity: 'DAILY', metric: 'USAGE_COST', groupBy: 'SERVICE', filters: {}, chartStyle: 'STACK',
};

it('defaults to the Pacific month to date across a UTC year boundary', () => {
  expect(defaultGcpCostRequest(new Date('2027-01-01T05:00:00Z'))).toEqual(fallback);
});

it('round-trips repeated filters, including unassigned projects', () => {
  const request: GcpCostReportRequest = {
    timePeriod: { start: '2026-01-01', end: '2027-01-01' },
    granularity: 'MONTHLY', metric: 'NET_COST', groupBy: 'SKU', chartStyle: 'LINE',
    filters: { project: [''], service: ['a', 'b'], sku: ['x+y'], region: ['US'] },
  };
  const params = serializeGcpCostSearch(request);
  expect(params.getAll('service')).toEqual(['a', 'b']);
  expect(params.get('project')).toBe('');
  expect(parseGcpCostSearch('?' + params, fallback)).toEqual(request);
});

it.each(['', 'metric=NET_COST', 'start=2026-01-01&end=2027-01-01&granularity=DAILY&metric=NET_COST&group=NONE&chart=BAR'])(
  'falls back on invalid or incomplete search %s', (search) => {
    expect(parseGcpCostSearch(search, fallback)).toEqual(fallback);
  },
);
