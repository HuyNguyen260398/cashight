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

const ASSETS = 'script[src], link[rel="stylesheet"][href]';
const assetUrls = (doc: Document) =>
  [...doc.querySelectorAll(ASSETS)].map((el) => el.getAttribute('src') ?? el.getAttribute('href'));

/**
 * True when the server's copy of this page uses only assets already loaded
 * here. Navigations are network-first, so a page opened after a release is
 * already new even though the previous worker still controls it. Asset names
 * contain a content hash. When unsure, answer false: the banner is harmless.
 */
async function pageIsCurrent(): Promise<boolean> {
  try {
    const response = await fetch(location.pathname, { cache: 'no-store' });
    if (!response.ok) return false;
    const served = assetUrls(new DOMParser().parseFromString(await response.text(), 'text/html'));
    const loaded = new Set(assetUrls(document));
    return served.length > 0 && served.every((url) => loaded.has(url));
  } catch {
    return false;
  }
}

/** Re-check sw.js on resume at most this often. */
const RESUME_CHECK_MS = 60_000;
/** Re-check sw.js this often while the app stays in the foreground. */
const PERIODIC_CHECK_MS = 30 * 60_000;

/**
 * The browser re-checks sw.js only on a full navigation; an installed app
 * kept alive across a deploy would never see the update. Check on resume
 * (throttled) and periodically while visible.
 */
function watchForUpdates(registration: ServiceWorkerRegistration): () => void {
  let lastCheck = 0;
  const check = () => {
    lastCheck = Date.now();
    registration.update().catch(() => {});
  };
  const onVisibilityChange = () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - lastCheck < RESUME_CHECK_MS) return;
    check();
  };
  const interval = setInterval(() => {
    if (document.visibilityState === 'visible') check();
  }, PERIODIC_CHECK_MS);
  document.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
    clearInterval(interval);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}

export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    let cancelled = false;
    let stopWatching: (() => void) | null = null;
    // A worker left waiting takes over once every Cashight tab is closed.
    const offerUnlessCurrent = async (worker: ServiceWorker) => {
      if (!(await pageIsCurrent()) && !cancelled) offerUpdate(worker);
    };
    navigator.serviceWorker
      .register('/sw.js')
      .then((registration) => {
        if (cancelled) return;
        stopWatching = watchForUpdates(registration);
        if (registration.waiting) void offerUnlessCurrent(registration.waiting);
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              void offerUnlessCurrent(installing);
            }
          });
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      stopWatching?.();
    };
  }, []);
  return null;
}
