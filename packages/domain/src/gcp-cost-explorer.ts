import { z } from 'zod';

const day = z.iso.date();
const dayMs = 86_400_000;
const shift = (date: string, days: number) =>
  new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);

const timePeriod = z.strictObject({ start: day, end: day }).refine(({ start, end }) => {
  if (!(start < end)) return false;
  const anniversary = new Date(start);
  anniversary.setUTCFullYear(anniversary.getUTCFullYear() + 1);
  return Date.parse(end) <= anniversary.getTime();
}, 'Choose a positive range of at most 12 months.');

const values = z.array(z.string().max(256)).max(100).optional();
const fields = ['service', 'sku', 'project', 'region'] as const;
export const GcpCostReportRequestSchema = z.strictObject({
  timePeriod,
  granularity: z.enum(['DAILY', 'MONTHLY']),
  metric: z.enum(['USAGE_COST', 'COST_WITHOUT_PROMOTIONS', 'NET_COST']),
  groupBy: z.enum(['NONE', 'SERVICE', 'SKU', 'PROJECT', 'REGION']),
  filters: z.strictObject({ service: values, sku: values, project: values, region: values }),
  chartStyle: z.enum(['BAR', 'STACK', 'LINE']),
}).refine(({ timePeriod: { start, end }, granularity }) =>
  granularity !== 'DAILY' || Date.parse(end) - Date.parse(start) <= 92 * dayMs,
'Daily reports are limited to 92 days.');
export type GcpCostReportRequest = z.infer<typeof GcpCostReportRequestSchema>;

export const GcpCostDimensionRequestSchema = z.strictObject({ field: z.enum(fields), timePeriod });
export type GcpCostDimensionRequest = z.infer<typeof GcpCostDimensionRequestSchema>;
export const GcpCostDimensionValuesSchema = z.strictObject({
  items: z.array(z.strictObject({ value: z.string().max(256), label: z.string() })).max(1000),
});
export const GcpCostErrorCodeSchema = z.enum([
  'COGNITO_REAUTH_REQUIRED', 'INVALID_COST_QUERY', 'GCP_BILLING_EXPORT_NOT_READY',
  'GCP_COST_ACCESS_DENIED', 'GCP_COST_QUERY_BUSY', 'GCP_COST_QUERY_FAILED',
]);
export type GcpCostErrorCode = z.infer<typeof GcpCostErrorCodeSchema>;

const amount = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const totals = { values: z.array(amount), total: amount };
export const GcpCostResultSchema = z.strictObject({
  source: z.enum(['BIGQUERY', 'CACHE']),
  asOf: z.iso.datetime({ offset: true }),
  firstAvailableDay: day,
  currencyOrUnit: z.string().min(1),
  estimated: z.boolean(),
  overview: z.strictObject({
    usageCost: amount, promotionalCredits: amount, otherCredits: amount,
    netCost: amount, average: amount,
  }).nullable(),
  periods: z.array(z.strictObject({ start: day, end: day, estimated: z.boolean() })),
  series: z.array(z.strictObject({ key: z.string(), label: z.string(), ...totals })).max(10),
  breakdown: z.array(z.strictObject({
    groupValues: z.array(z.string()), ...totals, estimated: z.boolean(),
  })),
});
export type GcpCostResult = z.infer<typeof GcpCostResultSchema>;

const pacific = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});
export function pacificDate(now: Date): string {
  return pacific.format(now);
}

export function gcpReportPeriods(request: GcpCostReportRequest, now: Date): GcpCostResult['periods'] {
  const periods: GcpCostResult['periods'] = [];
  const today = pacificDate(now);
  const yesterday = shift(today, -1);
  const { end } = request.timePeriod;
  let start = request.timePeriod.start;
  while (start < end) {
    const boundary = new Date(start);
    if (request.granularity === 'DAILY') boundary.setUTCDate(boundary.getUTCDate() + 1);
    else boundary.setUTCMonth(boundary.getUTCMonth() + 1, 1);
    const next = boundary.getTime() >= Date.parse(end) ? end : boundary.toISOString().slice(0, 10);
    periods.push({ start, end: next, estimated: start <= today && next > yesterday });
    start = next;
  }
  return periods;
}

export async function gcpCostQueryDigest(request: GcpCostReportRequest): Promise<string> {
  const { timePeriod: { start, end }, granularity, metric, groupBy, filters } = request;
  const canonical = JSON.stringify([
    start, end, granularity, metric, groupBy,
    ...fields.map((field) => [...new Set(filters[field])].sort()),
  ]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function gcpCostExpiry(request: GcpCostReportRequest, now: Date): number {
  const today = pacificDate(now);
  const end = request.timePeriod.end;
  const fresh = end > today.slice(0, 7) + '-01' || end > shift(today, -3);
  return Math.floor(now.getTime() / 1000) + (fresh ? 3600 : 86400);
}
