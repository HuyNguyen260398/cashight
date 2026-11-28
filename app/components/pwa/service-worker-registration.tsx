'use client';

import { useEffect } from 'react';
import { notify } from '@/app/components/console/notifications';

function offerUpdate(worker: ServiceWorker) {
  notify({
    id: 'sw-update',
    type: 'info',
    persistent: true,
    content: 'A new version of Cashight is available.',
    action: {
      text: 'Reload',
      onClick: () => {
        let reloaded = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (reloaded) return;
          reloaded = true;
          location.reload();
        });
        worker.postMessage({ type: 'SKIP_WAITING' });
      },
    },
  });
}

export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    let cancelled = false;
    navigator.serviceWorker
      .register('/sw.js')
      .then((registration) => {
        if (cancelled) return;
        if (registration.waiting) offerUpdate(registration.waiting);
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              offerUpdate(installing);
            }
          });
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return null;
}
