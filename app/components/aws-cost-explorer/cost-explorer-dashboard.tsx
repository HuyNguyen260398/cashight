'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import type { CostExplorerReportRequest } from '@cashight/domain/aws-cost-explorer';
import Alert from '@cloudscape-design/components/alert';
import { OfflineNotice, useIsOffline } from '@/app/components/pwa/offline-notice';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';

import { CostReportLayout, useRefreshCooldown } from '../cost-explorer/cost-report-layout';
import { ReportParameters } from './report-parameters';
import { CostBreakdown } from './cost-breakdown';
import { CostOverview } from './cost-overview';
import { CostUsageGraph } from './cost-usage-graph';
import { CognitoReauthWarning } from './cognito-reauth-warning';
import { useCostExplorer } from '@/frontend/hooks/use-cost-explorer';
import { useSessionCapabilities } from '@/frontend/hooks/use-session-capabilities';
import {
  createDefaultCostReportRequest,
  parseCostReportSearch,
  serializeCostReportSearch,
} from '@/frontend/lib/aws-cost-explorer-url';
import { AlertHeading } from '@/app/components/console/alert-heading';

const PAGE_TITLE = 'AWS Cost Explorer';
const PAGE_DESCRIPTION = 'Explore deployment-account costs with cached, read-only AWS queries.';

function PanelSkeleton({ label }: { label: string }) {
  return (
    <Container>
      <div aria-label={label} aria-busy="true">
        <StatusIndicator type="loading">{label}…</StatusIndicator>
      </div>
    </Container>
  );
}

function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <div>
      <ContentLayout
        header={
          <Header variant="h1" description={PAGE_DESCRIPTION}>
            {PAGE_TITLE}
          </Header>
        }
      >
        <SpaceBetween size="l">{children}</SpaceBetween>
      </ContentLayout>
    </div>
  );
}

function AccessState({
  label,
  error,
  onRetry,
}: {
  label: string;
  error?: string | null;
  onRetry?: () => void;
}) {
  const offline = useIsOffline();
  return (
    <div aria-busy={!error}>
      <ContentLayout header={<Header variant="h1">{PAGE_TITLE}</Header>}>
        {error && offline ? (
          <OfflineNotice />
        ) : error ? (
          <Alert type="error" action={onRetry ? <Button onClick={onRetry}>Try again</Button> : undefined}>
            {label}
          </Alert>
        ) : (
          <StatusIndicator type="loading">{label}</StatusIndicator>
        )}
      </ContentLayout>
    </div>
  );
}

function NativeCostExplorerDashboard() {
  const offline = useIsOffline();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const initialRequest = useMemo(
    () =>
      parseCostReportSearch(
        search,
        createDefaultCostReportRequest(),
      ),
    [search],
  );
  const {
    state,
    reports,
    reportsLoading,
    reportsError,
    run,
    refresh,
    saveReport,
    deleteReport,
    exportCsv,
  } = useCostExplorer();
  const cooldownActive = useRefreshCooldown(state.refreshCooldownUntil);
  /**
   * Everything in the request except `chartStyle` decides what AWS is asked for.
   * `chartStyle` is presentational, but it still travels in the URL — and Next's
   * router observes `replaceState` — so keying the run on the full request would
   * spend a fresh AWS round trip every time the chart toggle is clicked.
   */
  const queryKey = useMemo(
    () => JSON.stringify({ ...initialRequest, chartStyle: undefined }),
    [initialRequest],
  );
  const lastQueryKey = useRef<string | null>(null);

  // Clear on unmount only: the hook aborts its in-flight query when it unmounts,
  // so a remount (StrictMode does one in dev) has to be free to query again.
  useEffect(() => () => {
    lastQueryKey.current = null;
  }, []);

  useEffect(() => {
    if (lastQueryKey.current === queryKey) return;
    lastQueryKey.current = queryKey;
    run(initialRequest);
  }, [initialRequest, queryKey, run]);

  const activeRequest = state.request ?? initialRequest;
  const [chartStyle, setChartStyle] = useState<
    CostExplorerReportRequest['chartStyle']
  >(activeRequest.chartStyle);
  const [styleSource, setStyleSource] = useState(activeRequest);

  // Adjust during render rather than in an effect: a newly applied report brings
  // its own style, which must replace whatever the toggle was last set to.
  if (styleSource !== activeRequest) {
    setStyleSource(activeRequest);
    setChartStyle(activeRequest.chartStyle);
  }

  /**
   * Chart style is presentational, but it is part of the canonical query digest,
   * so re-running the report to change it would cost a fresh AWS round trip.
   * Keep it client-side and only rewrite the URL, which `useSearchParams` does
   * not observe — so no re-query is triggered.
   */
  const changeChartStyle = (next: CostExplorerReportRequest['chartStyle']) => {
    setChartStyle(next);
    const url = new URL(window.location.href);
    url.search = serializeCostReportSearch({
      ...activeRequest,
      chartStyle: next,
    }).toString();
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  };
  if (
    state.status === 'error' &&
    state.error?.code === 'COGNITO_REAUTH_REQUIRED'
  ) {
    return (
      <PageShell>
        <CognitoReauthWarning />
      </PageShell>
    );
  }

  const parameters = (
    <ReportParameters
      initialRequest={initialRequest}
      granularDataEnabled={false}
      compact
      onApply={run}
      savedReports={reports}
      reportsLoading={reportsLoading}
      reportsError={reportsError}
      onSaveReport={saveReport}
      onDeleteReport={deleteReport}
      chartStyle={chartStyle}
      onChartStyleChange={changeChartStyle}
    />
  );

  const report = state.status === 'loading' || state.status === 'idle' ? (
    <SpaceBetween size="l">
      <div aria-live="polite">
        <p className="visually-hidden">Loading cost and usage…</p>
        <PanelSkeleton label="Loading cost and usage overview" />
      </div>
      <PanelSkeleton label="Loading cost and usage graph" />
      <PanelSkeleton label="Loading cost and usage breakdown" />
    </SpaceBetween>
  ) : state.status === 'success' ? (
    <SpaceBetween size="l">
      <CostOverview
        request={activeRequest}
        result={state.result}
        forecast={state.forecast}
        comparison={state.comparison}
      />
      <CostUsageGraph
        request={activeRequest}
        result={state.result}
        forecast={state.forecast}
        comparison={state.comparison}
        chartStyle={chartStyle}
        onChartStyleChange={changeChartStyle}
      />
      <CostBreakdown
        request={activeRequest}
        result={state.result}
        comparison={state.comparison}
        onExportCsv={() => exportCsv(activeRequest)}
      />
    </SpaceBetween>
  ) : null;

  return (
    <CostReportLayout
      title={PAGE_TITLE}
      description={PAGE_DESCRIPTION}
      parameters={parameters}
      report={report}
      actions={
        <SpaceBetween size="xxs">
          <Button
            iconName="refresh"
            loading={state.status === 'loading'}
            disabled={cooldownActive}
            onClick={refresh}
            ariaLabel="Refresh from AWS"
          >
            Refresh from AWS
          </Button>
          {cooldownActive ? (
            <Box variant="small" color="text-body-secondary">
              Manual refresh available after{' '}
              {new Intl.DateTimeFormat('en-US', {
                hour: 'numeric',
                minute: '2-digit',
                timeZone: 'UTC',
              }).format(new Date(state.refreshCooldownUntil!))}{' '}
              UTC
            </Box>
          ) : null}
        </SpaceBetween>
      }
      notices={
        state.status === 'error' && offline ? (
          <OfflineNotice />
        ) : state.status === 'error' ? (
          <Alert type="error" header={<AlertHeading>Couldn&apos;t load Cost Explorer</AlertHeading>}>
            {state.error?.message ?? 'The AWS cost query failed. Adjust the report or try again.'}
          </Alert>
        ) : null
      }
    />
  );
}

export function CostExplorerDashboard() {
  const capabilities = useSessionCapabilities();

  if (capabilities.loading) {
    return <AccessState label="Checking AWS cost access…" />;
  }
  if (capabilities.error) {
    return (
      <AccessState
        label="AWS cost access could not be checked."
        error={capabilities.error}
        onRetry={capabilities.reload}
      />
    );
  }
  if (!capabilities.data?.canViewAwsCosts) {
    return (
      <PageShell>
        <CognitoReauthWarning />
      </PageShell>
    );
  }

  return <NativeCostExplorerDashboard />;
}
