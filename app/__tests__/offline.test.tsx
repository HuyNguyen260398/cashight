// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  upload: vi.fn(),
  invoices: vi.fn(),
  capabilities: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams('bank=VIB&period=month&year=2026&month=7'),
  usePathname: () => '/',
}));
vi.mock('@/frontend/api/client', () => ({ apiFetch: (...a: unknown[]) => mocks.apiFetch(...a) }));
vi.mock('@/frontend/auth/config', () => ({ getPublicConfig: () => ({ apiBaseUrl: 'https://api.example.test' }) }));
vi.mock('@/app/components/console/notifications', () => ({ notify: vi.fn() }));
vi.mock('@/frontend/hooks/use-upload-job', () => ({ useUploadJob: () => mocks.upload() }));
vi.mock('@/frontend/hooks/use-aws-invoices', () => ({ useAwsInvoices: () => mocks.invoices() }));
vi.mock('@/frontend/hooks/use-session-capabilities', () => ({ useSessionCapabilities: () => mocks.capabilities() }));

import OfflinePage from '../offline/page';
import { OfflineNotice } from '../components/pwa/offline-notice';
import { BankStatementHistory } from '../components/bank-statement-history';
import { BankStatementDashboard } from '../components/bank-statement-dashboard';
import { UploadDropzone } from '../components/upload-dropzone';
import { AwsInvoiceDashboard } from '../components/aws-invoices/aws-invoice-dashboard';
import { CostExplorerDashboard } from '../components/aws-cost-explorer/cost-explorer-dashboard';

const original = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine')!;
function setOnLine(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}
beforeEach(() => {
  setOnLine(true);
  mocks.upload.mockReturnValue({ state: { phase: 'idle' }, start: vi.fn(), reset: vi.fn() });
});
afterEach(() => {
  cleanup();
  delete (navigator as { onLine?: boolean }).onLine;
  Object.defineProperty(Navigator.prototype, 'onLine', original);
  vi.restoreAllMocks();
});

const COPY = /Cashight needs a connection to load your data\./;

it('offline page shows the copy and Retry reloads', async () => {
  const reload = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });
  render(<OfflinePage />);
  expect(screen.getByRole('heading', { name: "You're offline" })).toBeVisible();
  expect(screen.getByText('Cashight needs a connection to load your data.')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(reload).toHaveBeenCalledTimes(1);
  vi.unstubAllGlobals();
});

it('OfflineNotice is a warning alert with the offline copy', () => {
  render(<OfflineNotice />);
  expect(screen.getByRole('alert')).toHaveTextContent(COPY);
});

const items: never[] = [];

it('history: offline notice replaces the error; online keeps it', () => {
  const props = { items, bank: 'VIB' as const, loading: false, error: 'boom', onRetry: vi.fn(), onDelete: vi.fn() };
  setOnLine(false);
  const { unmount } = render(<BankStatementHistory {...props} />);
  expect(screen.getByText(COPY)).toBeVisible();
  expect(screen.queryByText(/Could not refresh statement history/)).not.toBeInTheDocument();
  unmount();
  setOnLine(true);
  render(<BankStatementHistory {...props} />);
  expect(screen.getByText(/Could not refresh statement history: boom/)).toBeVisible();
  expect(screen.queryByText(COPY)).not.toBeInTheDocument();
});

it('history: reacts to online/offline events', async () => {
  const props = { items, bank: 'VIB' as const, loading: false, error: 'boom', onRetry: vi.fn(), onDelete: vi.fn() };
  render(<BankStatementHistory {...props} />);
  expect(screen.getByText(/boom/)).toBeVisible();
  setOnLine(false);
  act(() => { window.dispatchEvent(new Event('offline')); });
  expect(screen.getByText(COPY)).toBeVisible();
  setOnLine(true);
  act(() => { window.dispatchEvent(new Event('online')); });
  expect(screen.getByText(/boom/)).toBeVisible();
});

it('dashboard: analytics failure offline shows the notice', async () => {
  setOnLine(false);
  mocks.apiFetch.mockImplementation(async (url: string) => {
    if (url.includes('/dashboard')) throw new Error('analytics down');
    return Response.json({ items: [], nextCursor: null });
  });
  render(<BankStatementDashboard />);
  await waitFor(() => expect(screen.getAllByText(COPY).length).toBeGreaterThan(0));
  expect(screen.queryByText('analytics down')).not.toBeInTheDocument();
});

it('upload: failed request offline shows the notice', () => {
  mocks.upload.mockReturnValue({ state: { phase: 'failed', error: 'Upload failed' }, start: vi.fn(), reset: vi.fn() });
  setOnLine(false);
  const { unmount } = render(<UploadDropzone bank="VIB" />);
  expect(screen.getByText(COPY)).toBeVisible();
  expect(screen.queryByText('Upload failed')).not.toBeInTheDocument();
  unmount();
  setOnLine(true);
  render(<UploadDropzone bank="VIB" />);
  expect(screen.getByText('Upload failed')).toBeVisible();
});

it('invoices: load failure offline shows the notice', () => {
  mocks.invoices.mockReturnValue({
    invoice: null, dashboard: null, history: [], loading: false, deleting: false, error: 'Unavailable',
    deleteInvoice: vi.fn(), refresh: vi.fn(),
  });
  setOnLine(false);
  render(<AwsInvoiceDashboard />);
  expect(screen.getByText(COPY)).toBeVisible();
  expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
});

it('cost explorer: capability check failure offline shows the notice', () => {
  mocks.capabilities.mockReturnValue({ data: null, loading: false, error: 'nope', reload: vi.fn() });
  setOnLine(false);
  const { unmount } = render(<CostExplorerDashboard />);
  expect(screen.getByText(COPY)).toBeVisible();
  unmount();
  setOnLine(true);
  render(<CostExplorerDashboard />);
  expect(screen.getByText('AWS cost access could not be checked.')).toBeVisible();
});
