import { describe, expect, it } from 'vitest';
import {
  GcpCostReportRequestSchema, GcpCostDimensionRequestSchema, gcpCostQueryDigest,
  gcpCostExpiry, gcpReportPeriods, pacificDate, type GcpCostReportRequest,
} from '@cashight/domain/gcp-cost-explorer';

const NOW = new Date('2026-12-19T20:00:00Z');
const daily = (start: string, end: string): GcpCostReportRequest => ({
  timePeriod: { start, end }, granularity: 'DAILY', metric: 'USAGE_COST',
  groupBy: 'SERVICE', filters: {}, chartStyle: 'STACK',
});
const monthly = (start: string, end: string): GcpCostReportRequest =>
  ({ ...daily(start, end), granularity: 'MONTHLY' });
const base = daily('2026-12-01', '2026-12-20');
function parse({ start, end, granularity }: { start: string; end: string; granularity: string }) {
  return GcpCostReportRequestSchema.safeParse({ ...daily(start, end), granularity });
}

describe('GCP cost reports', () => {
  it('uses the Pacific day, not the UTC day', () => {
    expect(pacificDate(new Date('2027-01-01T05:00:00Z'))).toBe('2026-12-31');
    expect(pacificDate(new Date('2026-07-01T07:00:00Z'))).toBe('2026-07-01');
  });
  it('limits ranges', () => {
    expect(parse({ granularity: 'DAILY', start: '2026-10-01', end: '2027-01-01' }).success).toBe(true);  // 92 days
    expect(parse({ granularity: 'DAILY', start: '2026-09-30', end: '2027-01-01' }).success).toBe(false);
    expect(parse({ granularity: 'MONTHLY', start: '2026-01-01', end: '2027-01-01' }).success).toBe(true);
    expect(parse({ granularity: 'MONTHLY', start: '2025-12-31', end: '2027-01-01' }).success).toBe(false);
  });
  it('marks periods that include today or yesterday as estimated', () => {
    const periods = gcpReportPeriods(daily('2026-12-16', '2026-12-20'), new Date('2026-12-19T20:00:00Z'));
    expect(periods.map((p) => p.estimated)).toEqual([false, false, true, true]);
  });
  it('splits partial months at month boundaries', () => {
    expect(gcpReportPeriods(monthly('2026-11-15', '2026-12-20'), NOW).map((p) => [p.start, p.end]))
      .toEqual([['2026-11-15', '2026-12-01'], ['2026-12-01', '2026-12-20']]);
  });
  it('has one digest for reordered filter values and any chart style', async () => {
    expect(await gcpCostQueryDigest({ ...base, filters: { service: ['b', 'a'] }, chartStyle: 'LINE' }))
      .toBe(await gcpCostQueryDigest({ ...base, filters: { service: ['a', 'b'] }, chartStyle: 'STACK' }));
  });
  it('caches one hour while December is current in Pacific time, 24 h once closed', () => {
    const december = monthly('2026-12-01', '2027-01-01');
    const at = (iso: string) => gcpCostExpiry(december, new Date(iso)) - Date.parse(iso) / 1000;
    expect(at('2027-01-01T05:00:00Z')).toBe(3600);
    expect(at('2027-01-02T20:00:00Z')).toBe(3600);   // closed, but rows for Dec 31 may still arrive
    expect(at('2027-01-05T20:00:00Z')).toBe(86400);
  });
  it('rejects invalid dates, empty ranges and oversized filters', () => {
    for (const request of [
      daily('2026-02-29', '2026-03-01'), daily('2026-01-01', '2026-01-01'),
      { ...base, filters: { sku: Array(101).fill('a') } },
      { ...base, filters: { project: ['x'.repeat(257)] } },
      { ...base, filters: { other: [] } },
    ]) expect(GcpCostReportRequestSchema.safeParse(request).success).toBe(false);
    expect(GcpCostDimensionRequestSchema.safeParse({
      field: 'region', timePeriod: { start: '2025-01-01', end: '2026-01-02' },
    }).success).toBe(false);
  });
  it('keeps a missing region distinct from no filter', async () => {
    expect(await gcpCostQueryDigest({ ...base, filters: { region: [''] } }))
      .not.toBe(await gcpCostQueryDigest(base));
  });
});
