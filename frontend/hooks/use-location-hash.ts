'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

/**
 * The current `location.hash` (e.g. `#statement-history`), empty on the
 * server and before hydration.
 *
 * `hashchange` covers in-page anchors and Back/Forward, but Next's
 * `router.push` writes the URL with `history.pushState`, which fires no
 * event — so the hash is also re-read after every route change. A push that
 * only changes the hash keeps the same path and query; callers that start
 * such a push report the new hash with the returned setter.
 */
export function useLocationHash(): [string, (hash: string) => void] {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [hash, setHash] = useState('');

  useEffect(() => {
    const sync = () => setHash(window.location.hash);
    sync();
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, [pathname, search]);

  const report = useCallback((next: string) => setHash(next), []);
  return [hash, report];
}
