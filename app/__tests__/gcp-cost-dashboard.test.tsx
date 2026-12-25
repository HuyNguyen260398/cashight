// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiRequestError, apiFetch } from '@/frontend/api/client';
import { GcpCostDashboard } from '@/app/components/gcp-cost-explorer/gcp-cost-dashboard';

let allowed = true;
let search = '';
const signIn = vi.fn();
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));
vi.mock('@/frontend/hooks/use-session-capabilities', () => ({
  useSessionCapabilities: () => ({ data: { canViewAwsCosts: allowed } }),
}));
vi.mock('@/frontend/api/client', async importOriginal => ({
  ...await importOriginal<typeof import('@/frontend/api/client')>(), apiFetch: vi.fn(),
}));
vi.mock('@/frontend/auth/config', () => ({ getPublicConfig: () => ({ apiBaseUrl: 'http://localhost' }) }));
vi.mock('@/frontend/auth/oidc', () => ({ getOidcManager: () => ({ signinRedirect: signIn }) }));
vi.mock('@/app/components/charts/use-highcharts', () => ({ useHighcharts: () => null }));

const result = {
  source: 'BIGQUERY', asOf: '2026-12-01T17:00:00Z', currencyOrUnit: 'VND',
  firstAvailableDay: '2026-11-01', estimated: false,
  overview: { usageCost: '1000', promotionalCredits: '-900', otherCredits: '-100',
    netCost: '-0.000000001', average: '0' },
  periods: [{ start: '2026-11-01', end: '2026-12-01', estimated: false }],
  breakdown: [], series: [],
};
const reply = (data: unknown) => Response.json({ digest: 'a'.repeat(64), result: data });

beforeEach(() => {
  allowed = true;
  search = 'start=2026-10-01&end=2026-12-01&granularity=MONTHLY&metric=NET_COST&group=SERVICE&chart=STACK';
  vi.mocked(apiFetch).mockImplementation(async () => reply(result));
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('keeps all credit figures visible for net cost and rounds negative zero', async () => {
  render(<GcpCostDashboard />);
  await screen.findByText('₫1,000');
  for (const value of ['-₫900', '-₫100', 'Net cost', 'Average per month']) {
    expect(screen.getAllByText(value).length).toBeGreaterThan(0);
  }
  expect(screen.getAllByText('₫0')).toHaveLength(2);
  expect(screen.queryByText('-₫0')).toBeNull();
  expect(screen.getByText(/Data starts on Nov 1, 2026/)).toBeVisible();
  expect(screen.getByText(/Data exported through .* UTC/)).toBeVisible();
});

it('explains the initial export delay', async () => {
  vi.mocked(apiFetch).mockRejectedValue(new ApiRequestError(424, {
    error: { code: 'GCP_BILLING_EXPORT_NOT_READY', message: "Google hasn't delivered billing data yet." },
  }));
  render(<GcpCostDashboard />);
  expect(await screen.findByText(/Google hasn't delivered billing data yet/)).toBeVisible();
  expect(screen.getByText(/five days/)).toBeVisible();
});

it('distinguishes empty reports from zero spend', async () => {
  vi.mocked(apiFetch).mockResolvedValue(reply({ ...result, overview: null }));
  render(<GcpCostDashboard />);
  expect(await screen.findByText('No cost data for this report')).toBeVisible();
  expect(screen.queryByText('₫0')).toBeNull();
});

it('only queries again for data changes', async () => {
  const { rerender } = render(<GcpCostDashboard />);
  await screen.findByText('₫1,000');
  search = search.replace('STACK', 'LINE');
  rerender(<GcpCostDashboard />);
  expect(apiFetch).toHaveBeenCalledTimes(1);
  search = search.replace('SERVICE', 'REGION');
  rerender(<GcpCostDashboard />);
  await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
});

it('offers native sign-in without fetching GCP data for federated sessions', async () => {
  allowed = false;
  render(<GcpCostDashboard />);
  await userEvent.click(screen.getByRole('button', { name: 'Continue with Cognito' }));
  expect(signIn).toHaveBeenCalledWith({ state: { returnTo: '/gcp/cost-explorer/' } });
  expect(apiFetch).not.toHaveBeenCalled();
});

it.each(['series', 'breakdown'])('rejects a truncated %s without displaying false zeroes', async key => {
  const row = key === 'series' ? { key: 'id', label: 'Service' } : { groupValues: ['Service'], estimated: false };
  vi.mocked(apiFetch).mockResolvedValue(reply({ ...result, [key]: [{ ...row, values: [], total: '0' }] }));
  render(<GcpCostDashboard />);
  expect(await screen.findByText(/Could not load Google Cloud costs/)).toBeVisible();
  expect(screen.queryByText('₫1,000')).toBeNull();
});

it('keeps SKU capitalized in the graph description', async () => {
  search = search.replace('SERVICE', 'SKU');
  render(<GcpCostDashboard />);
  expect(await screen.findByText('Net cost by SKU')).toBeVisible();
});

it('brings the report into view after applying parameters', async () => {
  const original = Element.prototype.scrollIntoView;
  const scrolled: string[] = [];
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this.id); };
  try {
    render(<GcpCostDashboard />);
    await screen.findByText('₫1,000');
    expect(scrolled).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Apply report' }));
    expect(scrolled).toEqual(['cost-report']);
  } finally {
    Element.prototype.scrollIntoView = original;
    window.history.replaceState(null, '', '/');
  }
});
