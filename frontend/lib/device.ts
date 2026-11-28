import { useSyncExternalStore } from 'react';

/** The one place the phone breakpoint lives. Phone means width < this. */
export const PHONE_MAX_WIDTH = 688;

const PHONE_QUERY = `(max-width: ${PHONE_MAX_WIDTH - 1}px)`;

function hasMatchMedia(): boolean {
  return typeof window.matchMedia === 'function';
}

function subscribePhone(onChange: () => void): () => void {
  if (!hasMatchMedia()) return () => {};
  const mql = window.matchMedia(PHONE_QUERY);
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}

/** False on the server and before hydration (desktop default). */
export function useIsPhone(): boolean {
  return useSyncExternalStore(
    subscribePhone,
    () => hasMatchMedia() && window.matchMedia(PHONE_QUERY).matches,
    () => false,
  );
}

const COARSE_QUERY = '(pointer: coarse)';

function subscribeCoarse(onChange: () => void): () => void {
  if (!hasMatchMedia()) return () => {};
  const mql = window.matchMedia(COARSE_QUERY);
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}

/** True when the primary pointer is a finger. False on the server and before hydration. */
export function useIsCoarsePointer(): boolean {
  return useSyncExternalStore(
    subscribeCoarse,
    () => hasMatchMedia() && window.matchMedia(COARSE_QUERY).matches,
    () => false,
  );
}

function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** Installed (standalone) app on a touch device. A desktop install is false. */
export function isInstalledPhoneApp(): boolean {
  if (typeof window === 'undefined') return false;
  return isStandalone() && window.matchMedia('(pointer: coarse)').matches;
}

/** iPhone/iPad browser tab (not yet installed to the home screen). */
export function isIosSafari(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent;
  const ios =
    /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  return ios && !isStandalone();
}
