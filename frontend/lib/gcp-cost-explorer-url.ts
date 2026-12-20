import {
  GcpCostReportRequestSchema, pacificDate, type GcpCostReportRequest,
} from '@cashight/domain/gcp-cost-explorer';

export function shiftGcpDay(day: string, days: number): string {
  const date = new Date(day);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return '';
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function defaultGcpCostRequest(now = new Date()): GcpCostReportRequest {
  const today = pacificDate(now);
  return {
    timePeriod: { start: today.slice(0, 7) + '-01', end: shiftGcpDay(today, 1) },
    granularity: 'DAILY', metric: 'USAGE_COST', groupBy: 'SERVICE', filters: {}, chartStyle: 'STACK',
  };
}

const fields = ['service', 'sku', 'project', 'region'] as const;
const single = ['start', 'end', 'granularity', 'metric', 'group', 'chart'];

export function parseGcpCostSearch(search: string, fallback: GcpCostReportRequest): GcpCostReportRequest {
  const params = new URLSearchParams(search);
  if (single.some((key) => params.getAll(key).length !== 1)) return fallback;
  const filters: GcpCostReportRequest['filters'] = {};
  for (const field of fields) {
    if (params.has(field)) filters[field] = params.getAll(field);
  }
  const parsed = GcpCostReportRequestSchema.safeParse({
    timePeriod: { start: params.get('start'), end: params.get('end') },
    granularity: params.get('granularity'),
    metric: params.get('metric'),
    groupBy: params.get('group'),
    chartStyle: params.get('chart'),
    filters,
  });
  return parsed.success ? parsed.data : fallback;
}

export function serializeGcpCostSearch(request: GcpCostReportRequest): URLSearchParams {
  const params = new URLSearchParams({
    ...request.timePeriod,
    granularity: request.granularity,
    metric: request.metric,
    group: request.groupBy,
    chart: request.chartStyle,
  });
  for (const field of fields) {
    for (const value of request.filters[field] ?? []) params.append(field, value);
  }
  return params;
}
