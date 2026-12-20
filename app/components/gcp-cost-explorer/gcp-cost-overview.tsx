import type { GcpCostReportRequest, GcpCostResult } from '@cashight/domain/gcp-cost-explorer';
import Badge from '@cloudscape-design/components/badge';
import Box from '@cloudscape-design/components/box';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import { formatCostValue, formatFreshness } from '../aws-cost-explorer/cost-format';
import styles from './gcp-cost-overview.module.css';

export const metricLabels = {
  USAGE_COST: 'Usage cost',
  COST_WITHOUT_PROMOTIONS: 'Cost without promotional credit',
  NET_COST: 'Net cost',
};

export function GcpCostOverview({ result, request }: {
  result: GcpCostResult;
  request: GcpCostReportRequest;
}) {
  const { overview } = result;
  if (!overview) return null;
  const entries = [
    ['Usage cost', overview.usageCost],
    ['Promotional credits', overview.promotionalCredits],
    ['Other credits', overview.otherCredits],
    ['Net cost', overview.netCost],
    [request.granularity === 'DAILY' ? 'Average per day' : 'Average per month', overview.average, metricLabels[request.metric]],
  ];

  return (
    <Container header={
      <Header variant="h2" description={
        <>
          {result.source === 'CACHE' && <Badge color="grey">Cached</Badge>}{' '}
          {result.estimated && <Badge color="severity-medium">Estimated</Badge>}{' '}
          Data exported through {formatFreshness(result.asOf)} UTC
        </>
      }>
        Cost and usage overview
      </Header>
    }>
      <dl className={styles.metrics}>
        {entries.map(([label, amount, detail]) => (
          <div key={label}>
            <dt><Box variant="awsui-key-label">{label}</Box></dt>
            <dd>
              <span>{formatCostValue(amount, result.currencyOrUnit)}</span>
              {detail && <Box display="block" variant="small" color="text-body-secondary">{detail}</Box>}
            </dd>
          </div>
        ))}
      </dl>
    </Container>
  );
}
