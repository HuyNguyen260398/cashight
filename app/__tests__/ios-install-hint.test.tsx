// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const device = vi.hoisted(() => ({ ios: true, installed: false }));
vi.mock('@/frontend/lib/device', () => ({
  isIosSafari: () => device.ios,
  isInstalledPhoneApp: () => device.installed,
}));

import { IosInstallHint, IOS_INSTALL_HINT_ENABLED } from '../components/pwa/ios-install-hint';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, String(v)),
    removeItem: (k) => void data.delete(k),
    key: (i) => [...data.keys()][i] ?? null,
  };
}
vi.stubGlobal('localStorage', memoryStorage());

const KEY = 'cashight.iosInstallHint.dismissed';
const TEXT = /Install Cashight: tap Share, then Add to Home Screen/;

beforeEach(() => {
  device.ios = true;
  device.installed = false;
  localStorage.clear();
});
afterEach(cleanup);

it('is enabled by default', () => {
  expect(IOS_INSTALL_HINT_ENABLED).toBe(true);
});

it('shows for iOS Safari, not installed, not dismissed', async () => {
  render(<IosInstallHint enabled />);
  expect(await screen.findByText(TEXT)).toBeVisible();
});

it.each([
  ['installed', () => { device.installed = true; }, true],
  ['dismissed', () => localStorage.setItem(KEY, '1'), true],
  ['android', () => { device.ios = false; }, true],
  ['disabled', () => {}, false],
])('is hidden when %s', async (_name, setup, enabled) => {
  setup();
  render(<IosInstallHint enabled={enabled} />);
  await Promise.resolve();
  expect(screen.queryByText(TEXT)).toBeNull();
});

it('dismissing sets the key and hides the hint', async () => {
  render(<IosInstallHint enabled />);
  await screen.findByText(TEXT);
  await userEvent.click(screen.getByRole('button', { name: /dismiss/i }));
  expect(localStorage.getItem(KEY)).toBe('1');
  expect(screen.queryByText(TEXT)).toBeNull();
});
