'use client';

import { Suspense } from 'react';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import { GcpCostDashboard } from '@/app/components/gcp-cost-explorer/gcp-cost-dashboard';
import { ProtectedRoute } from '@/frontend/auth/protected-route';
import { isGcpCostExplorerEnabled } from '@/frontend/config/features';

export default function GcpCostExplorerPage() {
  return (
    <ProtectedRoute>
      {isGcpCostExplorerEnabled() ? (
        <Suspense fallback={<StatusIndicator type="loading">Loading GCP Cost Explorer…</StatusIndicator>}>
          <GcpCostDashboard />
        </Suspense>
      ) : (
        <StatusIndicator type="info">GCP Cost Explorer is not enabled.</StatusIndicator>
      )}
    </ProtectedRoute>
  );
}
