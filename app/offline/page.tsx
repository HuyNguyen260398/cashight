'use client';

import Button from '@cloudscape-design/components/button';
import ContentLayout from '@cloudscape-design/components/content-layout';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { OFFLINE_BODY, OFFLINE_HEADER } from '@/app/components/pwa/offline-notice';

// Pre-cached by the service worker and served when a navigation fails offline.
// Deliberately not wrapped in ProtectedRoute: it must render without a session.
export default function OfflinePage() {
  return (
    <ContentLayout header={<Header variant="h1">{OFFLINE_HEADER}</Header>}>
      <SpaceBetween size="m">
        <p>{OFFLINE_BODY}</p>
        <Button onClick={() => location.reload()}>Retry</Button>
      </SpaceBetween>
    </ContentLayout>
  );
}
