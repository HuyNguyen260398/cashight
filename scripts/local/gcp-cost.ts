import {
  gcpReportPeriods,
  type GcpCostDimensionRequest,
} from '@cashight/domain/gcp-cost-explorer';
import {
  buildGcpCostResult,
  createBigQueryWarehouse,
  GcpCostAdapter,
} from '../../backend/server/gcp-cost-explorer-api/adapter';
import type { EnvLike } from './cognito-auth';

const dimension = (value: string, label = value) => ({ value, label });
const fields = ['service', 'sku', 'project', 'region'] as const;
const dailyCharges = [
  {
    service: dimension('compute', 'Compute Engine'), sku: dimension('cores', 'VM cores'),
    project: dimension('local-app'), region: dimension('asia-southeast1'),
    cost: BigInt(100_000), promo: BigInt(-20_000), other: BigInt(-5_000),
  },
  {
    service: dimension('gke', 'Kubernetes Engine'), sku: dimension('cluster', 'Cluster management'),
    project: dimension('local-app'), region: dimension('asia-southeast1'),
    cost: BigInt(60_000), promo: BigInt(0), other: BigInt(0),
  },
  {
    service: dimension('network', 'Networking'), sku: dimension('transfer', 'Data transfer'),
    project: dimension('local-network'), region: dimension('', 'No region'),
    cost: BigInt(20_000), promo: BigInt(0), other: BigInt(0),
  },
];

export function createLocalGcpCostAdapter(
  env: EnvLike = process.env,
): Pick<GcpCostAdapter, 'query' | 'listValues'> {
  if (env.LOCAL_GCP_COST_EXPLORER === 'real') {
    const projectId = env.GCP_BILLING_PROJECT?.trim();
    const datasetId = env.GCP_BILLING_DATASET?.trim();
    if (!projectId) throw new Error('Real GCP costs require GCP_BILLING_PROJECT.');
    if (!datasetId) throw new Error('Real GCP costs require GCP_BILLING_DATASET.');
    const config = { projectId, datasetId };
    return new GcpCostAdapter({ ...config, warehouse: createBigQueryWarehouse(config) });
  }

  return {
    async listValues({ field }) {
      return [...new Map(dailyCharges.map((row) => [row[field].value, row[field]])).values()];
    },
    async query(request) {
      const now = new Date();
      const field = request.groupBy.toLowerCase() as GcpCostDimensionRequest['field'] | 'none';
      const charges = dailyCharges.filter((charge) => fields.every((key) => {
        const selected = request.filters[key];
        return !selected?.length || selected.includes(charge[key].value);
      }));
      const rows = gcpReportPeriods(request, now).flatMap(({ start, end }) => {
        // UTC date boundaries count calendar days even across Pacific DST changes.
        const days = BigInt((Date.parse(end) - Date.parse(start)) / 86_400_000);
        return charges.map((charge) => {
          const group = field === 'none' ? dimension('total', 'Total') : charge[field];
          return {
            day: start, group_key: group.value, group_label: group.label, currency: 'VND',
            cost: String(days * charge.cost), promo: String(days * charge.promo),
            other: String(days * charge.other),
          };
        });
      });
      return buildGcpCostResult(request, rows, {
        first_available_day: request.timePeriod.start,
        exported_through: now.toISOString(),
        currency: 'VND',
      }, now);
    },
  };
}
