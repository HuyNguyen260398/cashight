// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const notify = vi.fn();
vi.mock('@/app/components/console/notifications', () => ({ notify: (n: unknown) => notify(n) }));

import { ServiceWorkerRegistration } from '@/app/components/pwa/service-worker-registration';

const postMessage = vi.fn();
const register = vi.fn();

beforeEach(() => {
  notify.mockClear();
  postMessage.mockClear();
  register.mockReset();
  register.mockResolvedValue({ waiting: { postMessage }, installing: null, addEventListener: vi.fn() });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register, controller: {}, addEventListener: vi.fn() },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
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
});
