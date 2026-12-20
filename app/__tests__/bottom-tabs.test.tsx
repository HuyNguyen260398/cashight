// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let search = '';
let pathname = '/';

vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock('@/app/components/console/visual-settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/components/console/visual-settings')>();
  return {
    ...actual,
    loadVisualSettings: vi.fn(() => ({ mode: 'light' })),
    saveVisualSettings: vi.fn(),
    applyVisualSettings: vi.fn(() => () => {}),
  };
});

import { DEFAULT_BANK } from '@cashight/domain/banks';
import { disableMotion } from '@cloudscape-design/global-styles';
import { AwsPageSwitch } from '@/app/components/console/aws-page-switch';
import { activeTabFor, tabsFor } from '@/app/components/console/bottom-tabs';
import { ConsoleShell } from '@/app/components/console/console-shell';
import { clearNotifications } from '@/app/components/console/notifications';

function stubPhone(isPhone: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: isPhone && query === '(max-width: 687px)',
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  disableMotion(true);
  search = '';
  pathname = '/';
  vi.unstubAllEnvs();
});

afterEach(() => {
  act(() => clearNotifications());
  cleanup();
  vi.unstubAllEnvs();
});

describe('tabsFor', () => {
  it('has four tabs ending with aws -> cost explorer when both flags are on', () => {
    const tabs = tabsFor({ costExplorer: true, billingInvoice: true });
    expect(tabs.map((t) => t.id)).toEqual(['banks', 'statements', 'upload', 'aws']);
    expect(tabs[3].href).toBe('/aws/cost-explorer/');
  });
  it('adds GCP last when enabled', () => {
    const tabs = tabsFor({ costExplorer: true, billingInvoice: true, gcpCostExplorer: true });
    expect(tabs.map((t) => t.id)).toEqual(['banks', 'statements', 'upload', 'aws', 'gcp']);
    expect(tabs[4]).toMatchObject({ text: 'GCP', href: '/gcp/cost-explorer/', iconName: 'globe' });
  });
  it('points aws at the invoice page when only invoices are on', () => {
    const tabs = tabsFor({ costExplorer: false, billingInvoice: true });
    expect(tabs[3].id).toBe('aws');
    expect(tabs[3].href).toBe('/aws/billing-invoice/');
  });
  it('has no aws tab when both flags are off', () => {
    const tabs = tabsFor({ costExplorer: false, billingInvoice: false });
    expect(tabs.map((t) => t.id)).toEqual(['banks', 'statements', 'upload']);
  });
});

describe('activeTabFor', () => {
  it.each([
    ['/', '', 'banks'],
    ['/', '#statement-history', 'statements'],
    ['/', '#statement-upload', 'upload'],
    ['/', '#something-else', 'banks'],
    ['/statements/', '', 'statements'],
    ['/upload/', '', 'upload'],
    ['/aws/cost-explorer/', '', 'aws'],
    ['/aws/billing-invoice/', '', 'aws'],
    ['/nope/', '', undefined],
  ])('%s%s -> %s', (path, hash, id) => {
    expect(activeTabFor(path, hash)).toBe(id);
  });
});

describe('ConsoleShell bottom tabs', () => {
  function renderShell() {
    render(
      <ConsoleShell email="huy@example.com" signOutAction={vi.fn(async () => {})}>
        <p>Page content</p>
      </ConsoleShell>,
    );
  }

  it('highlights GCP on phones when enabled', () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER', 'true');
    stubPhone(true);
    pathname = '/gcp/cost-explorer/';
    renderShell();
    expect(screen.getByRole('link', { name: 'GCP' })).toHaveAttribute('aria-current', 'page');
  });

  it('on phones renders the Primary nav, no side navigation, and keeps ?bank=', () => {
    stubPhone(true);
    search = 'bank=VIB';
    renderShell();
    const nav = screen.getByRole('navigation', { name: 'Primary' });
    expect(nav).toBeInTheDocument();
    expect(screen.queryByTestId('console-side-navigation')).toBeNull();
    expect(screen.getByRole('link', { name: /Banks/ })).toHaveAttribute('href', '/?bank=VIB');
    expect(screen.getByRole('link', { name: /Banks/ })).toHaveAttribute('aria-current', 'page');
  });

  it('links Banks to the default bank when the page has no ?bank=', () => {
    stubPhone(true);
    pathname = '/statements/';
    renderShell();
    expect(screen.getByRole('link', { name: /Banks/ })).toHaveAttribute('href', `/?bank=${DEFAULT_BANK}`);
  });

  it('points Statements and Upload at the current bank\'s dashboard sections', () => {
    stubPhone(true);
    search = 'bank=VIB&period=month&year=2026&month=6';
    renderShell();
    expect(screen.getByRole('link', { name: /Statements/ })).toHaveAttribute('href', '/?bank=VIB#statement-history');
    expect(screen.getByRole('link', { name: /Upload/ })).toHaveAttribute('href', '/?bank=VIB#statement-upload');
  });

  it('points Statements and Upload at the default bank when the page has no ?bank=', () => {
    stubPhone(true);
    pathname = '/aws/cost-explorer/';
    renderShell();
    expect(screen.getByRole('link', { name: /Statements/ })).toHaveAttribute('href', `/?bank=${DEFAULT_BANK}#statement-history`);
    expect(screen.getByRole('link', { name: /Upload/ })).toHaveAttribute('href', `/?bank=${DEFAULT_BANK}#statement-upload`);
  });

  it('highlights the tab named by the dashboard hash, and follows hash changes', async () => {
    stubPhone(true);
    search = 'bank=VIB';
    window.history.replaceState(null, '', '/?bank=VIB#statement-upload');
    try {
      renderShell();
      expect(screen.getByRole('link', { name: /Upload/ })).toHaveAttribute('aria-current', 'page');
      expect(screen.getByRole('link', { name: /Banks/ })).not.toHaveAttribute('aria-current');

      window.history.replaceState(null, '', '/?bank=VIB#statement-history');
      await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
      expect(screen.getByRole('link', { name: /Statements/ })).toHaveAttribute('aria-current', 'page');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('on desktop renders the side navigation and no Primary nav', () => {
    stubPhone(false);
    renderShell();
    expect(screen.getByTestId('console-side-navigation')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Primary' })).toBeNull();
  });
});

describe('AwsPageSwitch', () => {
  it('shows two options when both pages are enabled', () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_AWS_COST_EXPLORER', 'true');
    vi.stubEnv('NEXT_PUBLIC_ENABLE_AWS_BILLING_INVOICE', 'true');
    stubPhone(true);
    render(<AwsPageSwitch />);
    expect(screen.getAllByText('Cost Explorer')[0]).toBeInTheDocument();
    expect(screen.getAllByText('Billing Invoice')[0]).toBeInTheDocument();
  });
  it('renders nothing with one page enabled', () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_AWS_COST_EXPLORER', 'true');
    vi.stubEnv('NEXT_PUBLIC_ENABLE_AWS_BILLING_INVOICE', 'false');
    stubPhone(true);
    const { container } = render(<AwsPageSwitch />);
    expect(container).toBeEmptyDOMElement();
  });
  it('renders nothing on desktop', () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_AWS_COST_EXPLORER', 'true');
    vi.stubEnv('NEXT_PUBLIC_ENABLE_AWS_BILLING_INVOICE', 'true');
    stubPhone(false);
    const { container } = render(<AwsPageSwitch />);
    expect(container).toBeEmptyDOMElement();
  });
});
