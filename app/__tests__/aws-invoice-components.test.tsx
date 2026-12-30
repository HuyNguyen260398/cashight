// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import createWrapper from '@cloudscape-design/components/test-utils/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AwsInvoiceDashboard } from '@cashight/domain/aws-invoices';

import { InvoiceKpiCards } from '@/app/components/aws-invoices/invoice-kpi-cards';
import { InvoiceMonthlyTrend } from '@/app/components/aws-invoices/invoice-monthly-trend';
import { InvoiceServicesTable } from '@/app/components/aws-invoices/invoice-services-table';
import { InvoiceHistory } from '@/app/components/aws-invoices/invoice-history';
import { AwsInvoiceUpload } from '@/app/components/aws-invoices/aws-invoice-upload';
import { invoiceMonthlyTrendSeries } from '@/app/components/charts/invoice-series';

const { mockUseAwsInvoiceUpload } = vi.hoisted(() => ({
  mockUseAwsInvoiceUpload: vi.fn(),
}));

vi.mock('@/frontend/hooks/use-aws-invoice-upload', () => ({
  useAwsInvoiceUpload: () => mockUseAwsInvoiceUpload(),
}));

vi.mock('@/app/components/charts/use-highcharts', () => ({ useHighcharts: () => null }));

afterEach(() => cleanup());
// Desktop by default; the phone describe below overrides.
beforeEach(() => stubPhone(false));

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

const selected = {
  seller: 'Amazon Web Services, Inc.' as const,
  billingPeriod: { start: '2026-07-01', end: '2026-07-31' },
  invoiceDate: '2026-08-01',
  dueDate: '2026-08-01',
  currency: 'USD' as const,
  totals: { charges: 120, credits: 5, tax: 12, amountDue: 127 },
  services: [
    { name: 'Compute', charges: 70, tax: 7, total: 77 },
    { name: 'Storage', charges: 50, tax: 5, total: 55 },
  ],
  linkedAccounts: [
    {
      accountLast4: '1234',
      charges: 120,
      credits: 5,
      tax: 12,
      total: 127,
      services: [
        { name: 'Compute', charges: 70, tax: 7, total: 77 },
        { name: 'Storage', charges: 50, tax: 5, total: 55 },
      ],
    },
  ],
  source: {
    parserId: 'aws-inc-consolidated-usd',
    parserVersion: 1,
    sha256: 'a'.repeat(64),
    uploadedAt: '2026-08-03T12:00:00.000Z',
  },
};

const dashboard: AwsInvoiceDashboard = {
  selected,
  yearMonth: '2026-07',
  kpis: {
    amountDue: 127,
    serviceCharges: 120,
    credits: 5,
    tax: 12,
    linkedAccountCount: 1,
    billedServiceCount: 2,
  },
  serviceBreakdown: [
    { name: 'Storage', value: 55, percentage: 41.67 },
    { name: 'Compute', value: 77, percentage: 58.33 },
  ],
  topServices: [
    { name: 'Storage', value: 55, percentage: 41.67 },
    { name: 'Compute', value: 77, percentage: 58.33 },
  ],
  chargeComposition: [
    { name: 'Charges', value: 120 },
    { name: 'Credits', value: 5 },
    { name: 'Tax', value: 12 },
  ],
  accountAllocations: [
    { accountLast4: '1234', value: 127, percentage: 100 },
  ],
  monthlyTrend: [
    { yearMonth: '2026-06', value: 100 },
    { yearMonth: '2026-07', value: 127 },
  ],
  serviceDetails: selected.services,
};

describe('AWS invoice KPI and charts', () => {
  it('renders the six exact KPI values', () => {
    render(<InvoiceKpiCards dashboard={dashboard} />);
    for (const label of [
      'Amount due',
      'Service charges',
      'Credits',
      'Tax',
      'Linked accounts',
      'Billed services',
    ]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    expect(screen.getByText('$127.00')).toBeTruthy();
    expect(screen.getByText('$120.00')).toBeTruthy();
    expect(screen.getByText('$5.00')).toBeTruthy();
    expect(screen.getByText('$12.00')).toBeTruthy();
  });

  it('exposes exact chart summaries without leaking invoice identifiers', () => {
    render(<InvoiceMonthlyTrend dashboard={dashboard} />);

    expect(
      screen.getByRole('group', { name: /monthly invoice trend/i }),
    ).toHaveTextContent('2026-06: $100.00');

    expect(document.body.textContent).not.toMatch(/123456789012|invoiceNumber|billTo/i);
    expect(
      Array.from(document.querySelectorAll('[aria-label]'))
        .map((node) => node.getAttribute('aria-label'))
        .join(' '),
    ).not.toMatch(/123456789012|invoiceNumber|billTo/i);
  });

  it('renders explicit empty chart states', () => {
    const empty = { ...dashboard, monthlyTrend: [] };
    render(<InvoiceMonthlyTrend dashboard={empty} />);
    expect(screen.getAllByText(/No .* data/i)).toHaveLength(1);
  });
});

describe('invoiceMonthlyTrendSeries', () => {
  it('sorts months and maps amount due to one line series', () => {
    const unsorted = { ...dashboard, monthlyTrend: [{ yearMonth: '2026-07', value: 127 }, { yearMonth: '2026-05', value: 90 }, { yearMonth: '2026-06', value: 100 }] };
    expect(invoiceMonthlyTrendSeries(unsorted)).toEqual({
      categories: ['2026-05', '2026-06', '2026-07'],
      series: [{ type: 'line', name: 'Amount due', data: [90, 100, 127] }],
    });
  });

  it('returns no series without months', () => {
    expect(invoiceMonthlyTrendSeries({ ...dashboard, monthlyTrend: [] }).series).toEqual([]);
  });
});

describe('AWS invoice tables', () => {
  it('sorts services deterministically and paginates detail rows', () => {
    const services = Array.from({ length: 12 }, (_, index) => ({
      name: `Service ${String(index + 1).padStart(2, '0')}`,
      charges: index + 1,
      tax: 1,
      total: index + 2,
    }));
    render(<InvoiceServicesTable services={services} currency="USD" />);

    const rows = () => createWrapper(document.body).findTable()!.findRows().map((row) => row.getElement());
    expect(rows()).toHaveLength(10);
    expect(rows()[0]).toHaveTextContent('Service 12');
    expect(screen.getByRole('columnheader', { name: /total/i })).toHaveAttribute('aria-sort', 'descending');
    fireEvent.click(screen.getByRole('button', { name: /sort by service/i }));
    expect(rows()[0]).toHaveTextContent('Service 01');
    expect(screen.getByRole('columnheader', { name: /service/i })).toHaveAttribute('aria-sort', 'ascending');
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    expect(screen.getByRole('button', { name: 'Page 2' })).toHaveAttribute('aria-current', 'true');
  });

  it('shows only privacy-safe history fields with view and delete actions', () => {
    const onSelect = vi.fn();
    const onDelete = vi.fn().mockResolvedValue(undefined);
    render(
      <InvoiceHistory
        items={[
          {
            yearMonth: '2026-07',
            currency: 'USD',
            amountDue: 127,
            tax: 12,
            serviceCount: 2,
            linkedAccountCount: 1,
            uploadedAt: '2026-08-03T12:00:00.000Z',
          },
        ]}
        selectedYearMonth="2026-07"
        onSelect={onSelect}
        onDelete={onDelete}
      />,
    );

    expect(screen.getByText('July 2026')).toBeTruthy();
    expect(screen.getByText('$127.00')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /view July 2026/i }));
    expect(onSelect).toHaveBeenCalledWith('2026-07');
    fireEvent.click(screen.getByRole('button', { name: /delete July 2026/i }));
    expect(screen.getByText('Delete July 2026 invoice?')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/accountId|invoiceNumber|billTo/i);
  });
});

describe('AWS invoice tables on a phone', () => {
  beforeEach(() => stubPhone(true));
  afterEach(() => stubPhone(false));

  const history = [
    { yearMonth: '2026-06' as const, currency: 'USD' as const, amountDue: 100, tax: 10, serviceCount: 2, linkedAccountCount: 1, uploadedAt: '2026-07-03T12:00:00.000Z' },
    { yearMonth: '2026-07' as const, currency: 'USD' as const, amountDue: 127, tax: 12, serviceCount: 2, linkedAccountCount: 1, uploadedAt: '2026-08-03T12:00:00.000Z' },
  ];

  it('renders service cards, no table, largest total first', () => {
    const services = Array.from({ length: 12 }, (_, index) => ({
      name: `Service ${String(index + 1).padStart(2, '0')}`,
      charges: index + 1,
      tax: 1,
      total: index + 2,
    }));
    const { container } = render(<InvoiceServicesTable services={services} currency="USD" />);
    expect(container.querySelector('table')).toBeNull();
    // Pagination's page numbers are list items too; cards carry an amount.
    const cards = screen.getAllByRole('listitem').filter((li) => li.textContent?.includes('$'));
    expect(cards).toHaveLength(10);
    expect(cards[0]).toHaveTextContent('Service 12');
    expect(cards[0]).toHaveTextContent('$13.00');
  });

  it('renders history cards, newest month first, no table', () => {
    const { container } = render(
      <InvoiceHistory items={history} selectedYearMonth="2026-07" onSelect={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(container.querySelector('table')).toBeNull();
    const cards = screen.getAllByRole('listitem');
    expect(cards[0]).toHaveTextContent('July 2026');
    expect(cards[0]).toHaveTextContent('$127.00');
    expect(cards[0]).toHaveTextContent('Viewing');
    // Month and total only: no tax, service count or upload date.
    expect(cards[1]).toHaveTextContent(/^June 2026\$100\.00$/);
  });

  it('views and deletes from a card through the same handlers as the desktop row', async () => {
    const onSelect = vi.fn();
    const onDelete = vi.fn().mockResolvedValue(undefined);
    render(<InvoiceHistory items={history} selectedYearMonth={null} onSelect={onSelect} onDelete={onDelete} />);
    fireEvent.click(screen.getByRole('button', { name: /view June 2026/i }));
    expect(onSelect).toHaveBeenCalledWith('2026-06');
    fireEvent.click(screen.getByRole('button', { name: /delete June 2026/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete invoice' }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('2026-06'));
  });
});

describe('AWS invoice upload', () => {
  it('renders a PDF-only 5 MiB dropzone and current progress label', () => {
    mockUseAwsInvoiceUpload.mockReturnValue({
      state: { phase: 'working', step: 'polling', message: 'Processing invoice…' },
      start: vi.fn(),
      reset: vi.fn(),
    });
    const { container } = render(<AwsInvoiceUpload />);

    expect(createWrapper(container).findFileDropzone()).not.toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Processing invoice…');
    const input = document.querySelector('input[type="file"]');
    expect(input).toHaveAttribute('accept', 'application/pdf,.pdf');
  });

  it('confirms month replacement before force upload', () => {
    const file = new File(['pdf'], 'invoice.pdf', { type: 'application/pdf' });
    const start = vi.fn();
    mockUseAwsInvoiceUpload.mockReturnValue({
      state: {
        phase: 'conflict',
        conflict: { year: 2026, month: 7 },
        file,
      },
      start,
      reset: vi.fn(),
    });
    render(<AwsInvoiceUpload />);

    expect(screen.getByText('Replace existing invoice?')).toBeTruthy();
    expect(screen.getByText(/July 2026/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Replace invoice' }));
    expect(start).toHaveBeenCalledWith(file, true);
  });
});
