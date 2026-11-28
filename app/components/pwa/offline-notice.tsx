'use client';

import { useSyncExternalStore } from 'react';
import Alert from '@cloudscape-design/components/alert';

export const OFFLINE_HEADER = "You're offline";
export const OFFLINE_BODY = 'Cashight needs a connection to load your data.';

function subscribe(onChange: () => void) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

/** True only when the browser reports it is offline; assumed online on the server. */
export function useIsOffline(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine === false,
    () => false,
  );
}

export function OfflineNotice() {
  return (
    <div role="alert">
      <Alert type="warning" header={OFFLINE_HEADER}>
        {OFFLINE_BODY}
      </Alert>
    </div>
  );
}
