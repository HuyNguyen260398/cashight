import { BigQuery } from '@google-cloud/bigquery';
import { z } from 'zod';
import {
  GcpCostDimensionValuesSchema,
  GcpCostResultSchema,
  gcpReportPeriods,
  type GcpCostDimensionRequest,
  type GcpCostErrorCode,
  type GcpCostReportRequest,
  type GcpCostResult,
} from '@cashight/domain/gcp-cost-explorer';
import { addDecimalStrings, compareDecimalStrings, divideDecimalString, sumDecimalStrings } from '../../shared/decimal';
import { buildCostSql, buildCoverageSql, buildDimensionSql } from './sql';

type Row = Record<string, unknown>;
type Config = { projectId: string; datasetId: string };
export interface BillingWarehouse {
  listTables(): Promise<string[]>;
  run(query: string, params: Row, budgetMs?: number): Promise<Row[]>;
}

export class GcpCostAdapterError extends Error {
  constructor(public readonly code: GcpCostErrorCode, public readonly retryable = false) {
    super('GCP billing request failed.');
    this.name = 'GcpCostAdapterError';
  }
}

const timeoutMs = 20_000;

async function withDeadline<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new GcpCostAdapterError('GCP_COST_QUERY_FAILED', true)), timeoutMs);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createBigQueryWarehouse({ projectId, datasetId }: Config): BillingWarehouse {
  const client = new BigQuery({ projectId });
  return {
    async listTables() {
      const [tables] = await withDeadline(client.dataset(datasetId).getTables());
      return tables.map(table => table.id).filter(id => id !== undefined);
    },
    async run(query, params, budgetMs = timeoutMs) {
      const [rows] = await withDeadline(client.query({
        query, params, location: 'US', maximumBytesBilled: '1073741824', jobTimeoutMs: budgetMs,
      }));
      return rows;
    },
  };
}

function normalizeError(error: unknown) {
  if (error instanceof GcpCostAdapterError) return error;
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  const status = Number(code);
  if (status === 403) return new GcpCostAdapterError('GCP_COST_ACCESS_DENIED');
  if (status === 404) return new GcpCostAdapterError('GCP_BILLING_EXPORT_NOT_READY');
  const retryable = status === 429 || status === 408 || (status >= 500 && status < 600) ||
    code === 'ETIMEDOUT' || (error instanceof Error && /timeout|timed out/i.test(error.message));
  return new GcpCostAdapterError('GCP_COST_QUERY_FAILED', retryable);
}

const costRow = z.object({
  day: z.iso.date(), group_key: z.string(), group_label: z.string(), currency: z.string().min(1),
  cost: z.string(), promo: z.string(), other: z.string(),
});
type Series = GcpCostResult['series'];

function chartSeries(groups: Series): Series {
  if (groups.length <= 9) return groups;
  const remainder = groups.slice(9);
  return [...groups.slice(0, 9), {
    key: '__other__', label: 'Other',
    values: groups[0].values.map((_, i) => sumDecimalStrings(remainder.map(group => group.values[i]))),
    total: sumDecimalStrings(remainder.map(group => group.total)),
  }];
}

export function buildGcpCostResult(
  request: GcpCostReportRequest, rows: Row[], coverage: Row, now: Date,
): GcpCostResult {
  if (!coverage?.exported_through) throw new GcpCostAdapterError('GCP_BILLING_EXPORT_NOT_READY');
  const periods = gcpReportPeriods(request, now);
  const estimated = periods.some(period => period.estimated);
  const groups = new Map<string, Series[number]>();
  let currency: string | undefined;
  let usageCost = '0';
  let promotionalCredits = '0';
  let otherCredits = '0';
  for (const raw of rows) {
    const { day, group_key: key, group_label: label, currency: unit, cost, promo, other } = costRow.parse(raw);
    currency ??= unit;
    const index = periods.findIndex(period => period.start <= day && day < period.end);
    if (unit !== currency || index < 0) throw new GcpCostAdapterError('GCP_COST_QUERY_FAILED');
    usageCost = addDecimalStrings(usageCost, cost);
    promotionalCredits = addDecimalStrings(promotionalCredits, promo);
    otherCredits = addDecimalStrings(otherCredits, other);
    let amount = cost;
    if (request.metric !== 'USAGE_COST') amount = addDecimalStrings(amount, other);
    if (request.metric === 'NET_COST') amount = addDecimalStrings(amount, promo);
    const group = groups.get(key) ?? { key, label, values: periods.map(() => '0'), total: '0' };
    group.values[index] = addDecimalStrings(group.values[index], amount);
    group.total = addDecimalStrings(group.total, amount);
    groups.set(key, group);
  }

  const sorted = [...groups.values()].sort((a, b) =>
    compareDecimalStrings(b.total.replace(/^-/, ''), a.total.replace(/^-/, '')) || a.key.localeCompare(b.key),
  );
  const total = sumDecimalStrings(sorted.map(group => group.total));
  // Periods that end before the export begins are unknown spend, not zero spend.
  const firstDay = String(coverage.first_available_day);
  const coveredPeriods = periods.filter(period => period.end > firstDay).length;
  return GcpCostResultSchema.parse({
    source: 'BIGQUERY', asOf: coverage.exported_through, firstAvailableDay: coverage.first_available_day,
    currencyOrUnit: currency ?? coverage.currency, estimated, periods,
    overview: rows.length ? {
      usageCost, promotionalCredits, otherCredits,
      netCost: sumDecimalStrings([usageCost, promotionalCredits, otherCredits]),
      average: divideDecimalString(total, coveredPeriods),
    } : null,
    series: chartSeries(sorted),
    breakdown: sorted.map(({ label, values, total }) => ({
      groupValues: request.groupBy === 'NONE' ? [] : [label], values, total, estimated,
    })),
  });
}

const standardTable = /^gcp_billing_export_v1_[0-9A-F]{6}_[0-9A-F]{6}_[0-9A-F]{6}$/;

export class GcpCostAdapter {
  private table?: string;
  constructor(private readonly deps: Config & { warehouse: BillingWarehouse; now?: () => Date }) {}

  private async resolveTable() {
    if (this.table) return this.table;
    const { warehouse, projectId, datasetId } = this.deps;
    const candidates = (await warehouse.listTables()).filter(id => standardTable.test(id));
    if (!candidates.length) throw new GcpCostAdapterError('GCP_BILLING_EXPORT_NOT_READY');
    if (candidates.length > 1) throw new GcpCostAdapterError('GCP_COST_QUERY_FAILED');
    this.table = `${projectId}.${datasetId}.${candidates[0]}`;
    return this.table;
  }

  // A cold lookup and both SQL jobs share the deadline so the report
  // cannot outlive the query lock or the API request.
  private async withTable<T>(run: (table: string, budgetMs: number) => Promise<T>) {
    const deadline = Date.now() + timeoutMs;
    try {
      return await withDeadline(this.resolveTable().then(table => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new GcpCostAdapterError('GCP_COST_QUERY_FAILED', true);
        return run(table, remaining);
      }));
    } catch (error) {
      throw normalizeError(error);
    }
  }

  query(request: GcpCostReportRequest): Promise<GcpCostResult> {
    return this.withTable(async (table, budgetMs) => {
      const { query, params } = buildCostSql(table, request);
      const [rows, [coverage]] = await Promise.all([
        this.deps.warehouse.run(query, params, budgetMs),
        this.deps.warehouse.run(buildCoverageSql(table), {}, budgetMs),
      ]);
      return buildGcpCostResult(request, rows, coverage, this.deps.now?.() ?? new Date());
    });
  }

  listValues(request: GcpCostDimensionRequest) {
    return this.withTable(async (table, budgetMs) => {
      const { query, params } = buildDimensionSql(table, request);
      const items = await this.deps.warehouse.run(query, params, budgetMs);
      return GcpCostDimensionValuesSchema.parse({ items }).items;
    });
  }
}
