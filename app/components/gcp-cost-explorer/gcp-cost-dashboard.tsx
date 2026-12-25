'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import type { GcpCostReportRequest } from '@cashight/domain/gcp-cost-explorer';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import { useGcpCostExplorer } from '@/frontend/hooks/use-gcp-cost-explorer';
import { useSessionCapabilities } from '@/frontend/hooks/use-session-capabilities';
import {
  defaultGcpCostRequest, parseGcpCostSearch, serializeGcpCostSearch,
} from '@/frontend/lib/gcp-cost-explorer-url';
import { CostBreakdown } from '../aws-cost-explorer/cost-breakdown';
import { CostUsageGraph } from '../aws-cost-explorer/cost-usage-graph';
import { formatFreshness, formatPeriodLabel } from '../aws-cost-explorer/cost-format';
import { COST_REPORT_ID, CostReportLayout, useRefreshCooldown } from '../cost-explorer/cost-report-layout';
import { CognitoReauthWarning } from '../cost-explorer/cognito-reauth-warning';
import { OfflineNotice, useIsOffline } from '../pwa/offline-notice';
import { GcpCostOverview, metricLabels } from './gcp-cost-overview';
import { GcpReportParameters } from './gcp-report-parameters';

const title = 'GCP Cost Explorer';

function SignIn() {
  return (
    <CognitoReauthWarning
      heading="Continue with Cognito to view Google Cloud costs"
      body="Google Cloud billing data requires a native Cognito session."
      returnTo="/gcp/cost-explorer/"
    />
  );
}

function updateSearch(request: GcpCostReportRequest) {
  const query = serializeGcpCostSearch(request);
  window.history.replaceState(null, '', `?${query}${window.location.hash}`);
}

function applyReport(request: GcpCostReportRequest) {
  updateSearch(request);
  // Apply sits below a long form, so a short report would otherwise be off-screen.
  document.getElementById(COST_REPORT_ID)?.scrollIntoView();
}

function Report() {
  const search = useSearchParams().toString();
  const request = useMemo(() => parseGcpCostSearch(search, defaultGcpCostRequest()), [search]);
  const { state, run, refresh, exportCsv, loadValues } = useGcpCostExplorer();
  const { loading, result, error, refreshCooldownUntil } = state;
  const offline = useIsOffline();
  const coolingDown = useRefreshCooldown(refreshCooldownUntil ?? null);

  // Chart style travels in the URL but never requires another BigQuery job.
  const lastQuery = useRef<string | null>(null);
  useEffect(() => () => { lastQuery.current = null; }, []);
  useEffect(() => {
    const key = JSON.stringify({ ...request, chartStyle: undefined });
    if (lastQuery.current === key) return;
    lastQuery.current = key;
    void run(request);
  }, [request, run]);

  if (error?.code === 'COGNITO_REAUTH_REQUIRED') return <SignIn />;
  const chart = {
    ...request,
    metric: metricLabels[request.metric],
    groupBy: request.groupBy === 'NONE' ? [] : [{ type: 'DIMENSION', key: request.groupBy }],
  };
  const beforeStart = result && request.timePeriod.start < result.firstAvailableDay;
  const waiting = error?.code === 'GCP_BILLING_EXPORT_NOT_READY';
  return (
    <CostReportLayout
      title={title}
      description="Explore Google Cloud usage and credits by billing day in Pacific time."
      actions={
        <SpaceBetween size="xxs">
          <Button iconName="refresh" loading={loading} disabled={coolingDown || !result} onClick={refresh}>
            Refresh from BigQuery
          </Button>
          {coolingDown && refreshCooldownUntil && (
            <Box variant="small" color="text-body-secondary">
              Refresh available after {formatFreshness(refreshCooldownUntil)} UTC
            </Box>
          )}
        </SpaceBetween>
      }
      parameters={
        <GcpReportParameters request={request} onApply={applyReport} loadValues={loadValues} loading={loading} />
      }
      notices={beforeStart && (
        <Alert type="info">Data starts on {formatPeriodLabel(result.firstAvailableDay, 'DAILY')}. Earlier dates have no billing records.</Alert>
      )}
      report={
        error && offline ? <OfflineNotice /> : error ? (
          <Alert
            type={waiting ? 'info' : 'error'}
            header={error.message}
            action={waiting || error.retryable ? <Button onClick={() => void run(request)}>Try again</Button> : undefined}
          >
            {waiting && 'The first export can take up to five days after billing export is enabled.'}
          </Alert>
        ) : !result ? (
          <Container><StatusIndicator type="loading">Loading Google Cloud costs…</StatusIndicator></Container>
        ) : !result.overview ? (
          <Container header={<Header variant="h2">No cost data for this report</Header>}>
            Try a different date range or remove a filter.
          </Container>
        ) : (
          <SpaceBetween size="l">
            <GcpCostOverview request={request} result={result} />
            <CostUsageGraph
              request={chart}
              result={result}
              description={chart.metric + (chart.groupBy.length ? ' by ' + (request.groupBy === 'SKU' ? 'SKU' : request.groupBy.toLowerCase()) : '')}
              onChartStyleChange={chartStyle => updateSearch({ ...request, chartStyle })}
            />
            <CostBreakdown
              request={chart}
              result={result}
              description="CSV exports include all groups and retain the original precision."
              onExportCsv={() => exportCsv(request)}
            />
          </SpaceBetween>
        )
      }
    />
  );
}

export function GcpCostDashboard() {
  const { loading, data, error, reload } = useSessionCapabilities();
  if (data?.canViewAwsCosts && !loading && !error) return <Report />;
  return (
    <ContentLayout header={<Header variant="h1">{title}</Header>}>
      {loading ? <StatusIndicator type="loading">Checking access…</StatusIndicator> : error ? (
        <Alert type="error" action={<Button onClick={reload}>Try again</Button>}>
          Could not check access to Google Cloud costs.
        </Alert>
      ) : <SignIn />}
    </ContentLayout>
  );
}
