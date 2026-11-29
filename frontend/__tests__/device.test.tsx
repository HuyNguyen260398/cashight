// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PHONE_MAX_WIDTH, isInstalledPhoneApp, isIosSafari, useIsPhone } from '../lib/device';

type Listener = () => void;

function stubMatchMedia(initial: Record<string, boolean>) {
  const state = { ...initial };
  const listeners = new Map<string, Set<Listener>>();
  window.matchMedia = vi.fn((query: string) => ({
    get matches() {
      return state[query] ?? false;
    },
    media: query,
    addEventListener: (_: string, l: Listener) => {
      if (!listeners.has(query)) listeners.set(query, new Set());
      listeners.get(query)!.add(l);
    },
    removeEventListener: (_: string, l: Listener) => listeners.get(query)?.delete(l),
  })) as unknown as typeof window.matchMedia;
  return {
    set(query: string, matches: boolean) {
      state[query] = matches;
      listeners.get(query)?.forEach((l) => l());
    },
  };
}

const PHONE_QUERY = `(max-width: ${PHONE_MAX_WIDTH - 1}px)`;

function setNavigator(props: { userAgent?: string; standalone?: boolean; maxTouchPoints?: number }) {
  for (const [k, v] of Object.entries(props)) {
    Object.defineProperty(window.navigator, k, { value: v, configurable: true });
  }
}

function Probe() {
  return <span>{String(useIsPhone())}</span>;
}

afterEach(() => {
  cleanup();
  setNavigator({ userAgent: 'jsdom', standalone: undefined, maxTouchPoints: 0 });
});

describe('useIsPhone', () => {
  it('returns false on the server render even when the query matches', () => {
    stubMatchMedia({ [PHONE_QUERY]: true });
    expect(renderToString(<Probe />)).toContain('false');
  });

  it('is true after mount when the query matches, and tracks change events', () => {
    const mm = stubMatchMedia({ [PHONE_QUERY]: true });
    const { container } = render(<Probe />);
    expect(container.textContent).toBe('true');
    act(() => mm.set(PHONE_QUERY, false));
    expect(container.textContent).toBe('false');
  });
});

describe('isInstalledPhoneApp', () => {
  it('is true for standalone + coarse', () => {
    stubMatchMedia({ '(display-mode: standalone)': true, '(pointer: coarse)': true });
    expect(isInstalledPhoneApp()).toBe(true);
  });
  it('is false for standalone + fine pointer', () => {
    stubMatchMedia({ '(display-mode: standalone)': true, '(pointer: coarse)': false });
    expect(isInstalledPhoneApp()).toBe(false);
  });
  it('is false for a browser tab + coarse', () => {
    stubMatchMedia({ '(pointer: coarse)': true });
    expect(isInstalledPhoneApp()).toBe(false);
  });
  it('is true for navigator.standalone + coarse', () => {
    stubMatchMedia({ '(pointer: coarse)': true });
    setNavigator({ standalone: true });
    expect(isInstalledPhoneApp()).toBe(true);
  });
});

describe('isIosSafari', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1';
  it('is true for an iPhone in a browser tab', () => {
    stubMatchMedia({});
    setNavigator({ userAgent: IPHONE });
    expect(isIosSafari()).toBe(true);
  });
  it('is true for iPadOS reporting as a Mac with touch', () => {
    stubMatchMedia({});
    setNavigator({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', maxTouchPoints: 5 });
    expect(isIosSafari()).toBe(true);
  });
  it('is false for Android', () => {
    stubMatchMedia({});
    setNavigator({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120 Mobile Safari/537.36' });
    expect(isIosSafari()).toBe(false);
  });
  it('is false for an installed iPhone', () => {
    stubMatchMedia({ '(display-mode: standalone)': true });
    setNavigator({ userAgent: IPHONE, standalone: true });
    expect(isIosSafari()).toBe(false);
  });
});
