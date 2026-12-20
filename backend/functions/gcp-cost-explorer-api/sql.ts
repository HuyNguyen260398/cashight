import type { GcpCostDimensionRequest, GcpCostReportRequest } from '@cashight/domain/gcp-cost-explorer';

const dimensions = {
  service: { key: "IFNULL(service.id, '')", label: "COALESCE(service.description, service.id, 'No service')" },
  sku: {
    key: "IFNULL(sku.id, '')",
    label: "CONCAT(COALESCE(sku.description, sku.id, 'No SKU'), ' (', IFNULL(service.description, 'No service'), ')')",
  },
  project: { key: "IFNULL(project.id, '')", label: "COALESCE(NULLIF(project.id, ''), 'No project')" },
  region: { key: "IFNULL(location.region, '')", label: "COALESCE(NULLIF(location.region, ''), 'No region')" },
};
type Field = keyof typeof dimensions;
const usageDay = "DATE(usage_start_time, 'America/Los_Angeles')";
const range = `${usageDay} >= DATE(@start) AND ${usageDay} < DATE(@end)`;

function tableRef(table: string) {
  if (!/^[\w-]+\.\w+\.\w+$/.test(table)) throw new Error('Invalid export table');
  return '`' + table + '`';
}

export function buildCostSql(table: string, request: GcpCostReportRequest) {
  const group = request.groupBy === 'NONE'
    ? { key: "'total'", label: "'Total'" }
    : dimensions[request.groupBy.toLowerCase() as Field];
  const params: Record<string, unknown> = { ...request.timePeriod };
  const predicates = [range];
  for (const field of Object.keys(dimensions) as Field[]) {
    const values = request.filters[field];
    if (!values?.length) continue;
    params[field] = values;
    predicates.push(`${dimensions[field].key} IN UNNEST(@${field})`);
  }

  // Aggregate repeated credits per usage row before summing to avoid multiplying cost.
  const query = `
    SELECT FORMAT_DATE('%F', day) AS day, group_key, ANY_VALUE(group_label) AS group_label, currency,
      CAST(SUM(cost) AS STRING) AS cost, CAST(SUM(promo) AS STRING) AS promo, CAST(SUM(other) AS STRING) AS other
    FROM (
      SELECT ${usageDay} AS day, ${group.key} AS group_key, ${group.label} AS group_label, currency,
        CAST(cost AS NUMERIC) AS cost,
        IFNULL((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(credits) c WHERE c.type = 'PROMOTION'), 0) AS promo,
        IFNULL((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(credits) c WHERE IFNULL(c.type, '') != 'PROMOTION'), 0) AS other
      FROM ${tableRef(table)}
      WHERE ${predicates.join(' AND ')}
    )
    GROUP BY day, group_key, currency`;
  return { query, params };
}

export function buildCoverageSql(table: string) {
  return `
    SELECT FORMAT_DATE('%F', MIN(${usageDay})) AS first_available_day,
      FORMAT_TIMESTAMP('%FT%H:%M:%E6SZ', MAX(export_time), 'UTC') AS exported_through,
      MAX_BY(currency, export_time) AS currency
    FROM ${tableRef(table)}`;
}

export function buildDimensionSql(table: string, request: GcpCostDimensionRequest) {
  const { key, label } = dimensions[request.field];
  const query = `
    SELECT ${key} AS value, ANY_VALUE(${label}) AS label
    FROM ${tableRef(table)}
    WHERE ${range}
    GROUP BY value ORDER BY label, value LIMIT 1000`;
  return { query, params: { ...request.timePeriod } };
}
