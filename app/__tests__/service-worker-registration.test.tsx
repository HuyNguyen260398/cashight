// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const notify = vi.fn();
vi.mock('@/app/components/console/notifications', () => ({ notify: (n: unknown) => notify(n) }));

import { ServiceWorkerRegistration } from '@/app/components/pwa/service-worker-registration';

const postMessage = vi.fn();
const register = vi.fn();
const update = vi.fn();

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  notify.mockClear();
  postMessage.mockClear();
  register.mockReset();
  update.mockReset();
  update.mockResolvedValue(undefined);
  register.mockResolvedValue({ waiting: { postMessage }, installing: null, addEventListener: vi.fn(), update });
  stubAssets(['/_next/static/new.js'], ['/_next/static/old.js']);
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register, controller: {}, addEventListener: vi.fn() },
  });
});

/** The server's copy of the page, and the assets this page loaded. */
function stubAssets(served: string[], loaded: string[]) {
  const tag = (src: string) => (src.endsWith('.css') ? `<link rel="stylesheet" href="${src}">` : `<script src="${src}"></script>`);
  document.head.innerHTML = loaded.map(tag).join('');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(`<html><head>${served.map(tag).join('')}</head></html>`)));
}

afterEach(() => {
  cleanup();
  document.head.innerHTML = '';
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('ServiceWorkerRegistration', () => {
  it('does not register outside production', async () => {
    render(<ServiceWorkerRegistration />);
    await act(async () => {});
    expect(register).not.toHaveBeenCalled();
  });

  it('offers an update when a worker is already waiting', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    render(<ServiceWorkerRegistration />);
    await vi.waitFor(() => expect(notify).toHaveBeenCalled());
    expect(register).toHaveBeenCalledWith('/sw.js');
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'sw-update',
        type: 'info',
        persistent: true,
        content: 'A new version of Cashight is available.',
        action: expect.objectContaining({ text: 'Reload' }),
      }),
    );
  });

  it('posts SKIP_WAITING when Reload is clicked', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    render(<ServiceWorkerRegistration />);
    await vi.waitFor(() => expect(notify).toHaveBeenCalled());
    notify.mock.calls[0][0].action.onClick();
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('stays quiet when this page already runs the new version', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    stubAssets(['/_next/static/new.js', '/_next/static/new.css'], ['/_next/static/new.js', '/_next/static/new.css', '/_next/static/lazy.js']);
    render(<ServiceWorkerRegistration />);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(notify).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('offers the update when only the stylesheet changed, or the check fails', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    stubAssets(['/_next/static/a.js', '/_next/static/new.css'], ['/_next/static/a.js', '/_next/static/old.css']);
    const first = render(<ServiceWorkerRegistration />);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    first.unmount();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    render(<ServiceWorkerRegistration />);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
  });

  it('checks for a new version when the app becomes visible, at most once a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.stubEnv('NODE_ENV', 'production');
    render(<ServiceWorkerRegistration />);
    await act(async () => {});

    setVisibility('visible');
    expect(update).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 30_000);
    setVisibility('hidden');
    setVisibility('visible');
    expect(update).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 31_000);
    setVisibility('visible');
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('checks for a new version every 30 minutes while visible', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.stubEnv('NODE_ENV', 'production');
    setVisibility('visible');
    render(<ServiceWorkerRegistration />);
    await act(async () => {});
    update.mockClear();

    vi.advanceTimersByTime(30 * 60_000);
    expect(update).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    update.mockClear();
    vi.advanceTimersByTime(30 * 60_000);
    expect(update).not.toHaveBeenCalled();
  });

  it('stops checking after unmount', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.stubEnv('NODE_ENV', 'production');
    const { unmount } = render(<ServiceWorkerRegistration />);
    await act(async () => {});
    unmount();
    update.mockClear();

    setVisibility('visible');
    vi.advanceTimersByTime(60 * 60_000);
    expect(update).not.toHaveBeenCalled();
  });
});
