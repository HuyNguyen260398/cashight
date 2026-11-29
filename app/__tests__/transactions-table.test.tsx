// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import createWrapper from '@cloudscape-design/components/test-utils/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transaction } from '@/lib/schemas';
import { TransactionsTable } from '../components/transactions-table';

afterEach(cleanup);
// Desktop by default; the phone describe below overrides.
beforeEach(() => stubPhone(false));

function tx(day: number, amountVnd: number, category = 'Shopping'): Transaction {
  const date = `2026-07-${String(day).padStart(2, '0')}`;
  return { date, postingDate: date, description: `Merchant ${day}`, currency: 'VND', originalAmount: Math.abs(amountVnd), amountVnd, category, isInstallment: false, isInternational: false };
}

const rows = Array.from({ length: 25 }, (_, i) => tx(i + 1, (i + 1) * 1000));

function bodyRows(container: HTMLElement) {
  return createWrapper(container).findTable()!.findRows();
}

it('is a Cloudscape table showing 10 rows per page, newest first', () => {
  const { container } = render(<TransactionsTable transactions={rows} />);
  const tableRows = bodyRows(container);
  expect(tableRows).toHaveLength(10);
  expect(tableRows[0].getElement()).toHaveTextContent('2026-07-25');
  expect(createWrapper(container).findPagination()!.findPageNumbers()).toHaveLength(3);
});

it('shows the last 5 rows on page 3', async () => {
  const { container } = render(<TransactionsTable transactions={rows} />);
  await userEvent.click(screen.getByRole('button', { name: 'Page 3' }));
  expect(bodyRows(container)).toHaveLength(5);
  expect(bodyRows(container)[0].getElement()).toHaveTextContent('2026-07-05');
});

it('sorts by amount when its header is activated', async () => {
  const { container } = render(<TransactionsTable transactions={[tx(1, 5000), tx(2, -9000, 'Cashback'), tx(3, 100)]} />);
  createWrapper(container).findTable()!.findColumnSortingArea(4)!.click();
  // First activation sorts descending, like the old header toggle.
  expect(bodyRows(container).map((r) => r.getElement().textContent)).toEqual([
    expect.stringContaining('Merchant 1'),
    expect.stringContaining('Merchant 3'),
    expect.stringContaining('Merchant 2'),
  ]);
});

it('keeps the columns and shows each category name', () => {
  const { container } = render(<TransactionsTable transactions={[tx(1, -9000, 'Cashback')]} />);
  const headers = createWrapper(container).findTable()!.findColumnHeaders().map((h) => h.getElement().textContent);
  expect(headers).toEqual(['Date', 'Description', 'Category', 'Amount']);
  expect(screen.getByText('Cashback')).toBeVisible();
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

  it('renders cards, no table, with credits in the success colour', () => {
    const { container } = render(<TransactionsTable transactions={[tx(1, 5000), tx(2, -519020, 'Cashback')]} />);
    expect(container.querySelector('table')).toBeNull();
    const credit = screen.getByText('Merchant 2').closest('li')!;
    expect(credit.querySelector('[class*="color-text-status-success"]')).not.toBeNull();
    expect(screen.getByText('Merchant 1').closest('li')!.querySelector('[class*="color-text-status-success"]')).toBeNull();
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Transactions', 'Thu 2 Jul', 'Wed 1 Jul']);
  });

  it('reorders the cards when Amount: Highest is chosen', () => {
    const { container } = render(<TransactionsTable transactions={[tx(1, 5000), tx(2, 9000), tx(3, 100)]} />);
    const names = () => screen.getAllByRole('listitem').map((li) => /Merchant \d/.exec(li.textContent ?? '')?.[0]).filter(Boolean);
    expect(names()).toEqual(['Merchant 3', 'Merchant 2', 'Merchant 1']);
    const select = createWrapper(container).findSelect()!;
    select.openDropdown();
    select.selectOptionByValue('amountVnd:desc');
    expect(names()).toEqual(['Merchant 2', 'Merchant 1', 'Merchant 3']);
  });

  it('shows no day headers under a non-date sort, and each card shows its date', () => {
    const { container } = render(<TransactionsTable transactions={[tx(1, 5000), tx(2, 9000), tx(3, 100)]} />);
    const select = createWrapper(container).findSelect()!;
    select.openDropdown();
    select.selectOptionByValue('amountVnd:desc');
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Transactions']);
    expect(screen.getByText('Merchant 2').closest('li')).toHaveTextContent('2026-07-02');
  });
});
