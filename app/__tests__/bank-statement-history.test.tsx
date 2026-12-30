// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BankStatementHistory } from '../components/bank-statement-history';
import type { StatementListItem } from '@/frontend/api/contracts';
const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push }) }));
afterEach(cleanup);
// Desktop by default; the phone describe below overrides.
beforeEach(() => stubPhone(false));
const items: StatementListItem[] = Array.from({ length: 13 }, (_, index) => ({
  statementId: `2026-07-${1000 + index}`, bank: 'TPBank', cardLast4: String(1000 + index),
  statementDate: '2026-07-01', totalSpend: index + 1, transactionCount: 1, uploadedAt: '2026-08-01T00:00:00Z',
}));
items.push({ ...items[0], statementId: '2026-06-2222', bank: 'VIB', cardLast4: '2222', statementDate: '2026-06-01' });
const actions = { onDelete: vi.fn(), onRetry: vi.fn() };

it('filters before pagination and resets the page when the bank changes', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<BankStatementHistory items={items} bank="TPBank" loading={false} error={null} {...actions} />);
  expect(screen.getAllByRole('row')).toHaveLength(13);
  expect(screen.queryByText('****2222')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /next/i }));
  expect(screen.getAllByRole('row')).toHaveLength(2);
  rerender(<BankStatementHistory items={items} bank="VIB" loading={false} error={null} {...actions} />);
  expect(screen.getByText('****2222')).toBeVisible();
  expect(screen.queryByText('****1000')).not.toBeInTheDocument();
  const url = new URL(screen.getByRole('link', { name: '2026-06' }).getAttribute('href')!, 'https://example.test');
  expect(url.searchParams.get('bank')).toBe('VIB');
  expect(url.searchParams.get('month')).toBe('6');
});

it('never shows mixed history before the API resolves a bank', () => {
  render(<BankStatementHistory items={items} bank={null} loading={false} error={null} {...actions} />);
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

it('keeps loaded rows and offers retry on refresh failure', async () => {
  render(<BankStatementHistory items={items} bank="VIB" loading={false} error="offline" {...actions} />);
  expect(screen.getByText('****2222')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('offline');
  await userEvent.click(screen.getByRole('button', { name: /retry/i }));
  expect(actions.onRetry).toHaveBeenCalled();
});

it('requires confirmation and preserves a row on cancelled deletion', async () => {
  render(<BankStatementHistory items={items} bank="VIB" loading={false} error={null} {...actions} />);
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
  const dialog = screen.getByRole('dialog');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(screen.getByText('****2222')).toBeVisible();
  expect(actions.onDelete).not.toHaveBeenCalled();
});

function stubPhone(isPhone: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: isPhone && query === '(max-width: 687px)',
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    onchange: null,
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

describe('on a phone', () => {
  beforeEach(() => stubPhone(true));
  afterEach(() => stubPhone(false));

  it('shows only the month and total, and View opens that month', async () => {
    render(<BankStatementHistory items={items} bank="VIB" loading={false} error={null} {...actions} />);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const row = screen.getByText('June 2026').closest('li')!;
    expect(row).toHaveTextContent(/^June 20261\s₫$/);
    await userEvent.click(within(row).getByRole('button', { name: 'View June 2026' }));
    const url = new URL(push.mock.lastCall![0], 'https://example.test');
    expect(url.searchParams.get('bank')).toBe('VIB');
    expect(url.searchParams.get('month')).toBe('6');
  });

  it('adds the card digits only when two statements share a month', () => {
    const may = { ...items[0], statementId: '2026-05-1000', statementDate: '2026-05-01' };
    render(<BankStatementHistory items={[items[0], items[1], may]} bank="TPBank" loading={false} error={null} {...actions} />);
    expect(screen.getByRole('button', { name: 'Delete July 2026 ****1000' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Delete July 2026 ****1001' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Delete May 2026' })).toBeVisible();
  });

  it('pages 12 rows at a time and deletes through the same confirmation', async () => {
    const onDelete = vi.fn().mockResolvedValue(undefined);
    render(<BankStatementHistory items={items} bank="TPBank" loading={false} error={null} onRetry={vi.fn()} onDelete={onDelete} />);
    const deleteButtons = screen.getAllByRole('button', { name: /^Delete July 2026/ });
    expect(deleteButtons).toHaveLength(12);
    await userEvent.click(deleteButtons[0]);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getAllByRole('button', { name: /^Delete July 2026/ })).toHaveLength(1);
  });
});
