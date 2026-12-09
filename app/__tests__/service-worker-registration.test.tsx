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
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register, controller: {}, addEventListener: vi.fn() },
  });
});

afterEach(() => {
  cleanup();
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
    await act(async () => {});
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
    await act(async () => {});
    notify.mock.calls[0][0].action.onClick();
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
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
