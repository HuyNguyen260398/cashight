// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AggregatedView } from '@/lib/aggregations';
import { KpiCards } from '../components/kpi-cards';

afterEach(cleanup);
beforeEach(() => stubPhone(false));

const view = {
  totals: { totalSpend: 12345678, totalInstallments: 3456789, totalCashback: 345000, totalFeesAndInterest: 456789 },
  byCategory: [{ category: 'Software & Subscriptions', value: 1234567, pct: 5 }],
  latestStatement: { statementBalance: 23456789, statementDate: '2026-11-21' },
} as unknown as AggregatedView;

describe('KpiCards', () => {
  it('keeps each amount on one line, so only the ₫ sign can wrap', () => {
    const { container } = render(<KpiCards view={view} />);
    const amounts = [...container.querySelectorAll('.kpi-amount')].map((el) => el.textContent);
    expect(amounts).toEqual(['12.345.678', '23.456.789', '3.456.789', '1.234.567', '456.789', '345.000']);
  });

  it('writes the balance date in English, matching its label', () => {
    render(<KpiCards view={view} />);
    expect(screen.getByText('As of 21 Nov 2026')).toBeInTheDocument();
  });

  it('uses the 18px heading size for amounts on phones instead of the display size', () => {
    stubPhone(true);
    const { container } = render(<KpiCards view={view} />);
    const amount = container.querySelector('.kpi-amount')!;
    expect(amount.closest('[class*="value-large-variant"]')).toBeNull();
    expect(amount.closest('[class*="font-size-heading-m"]')).not.toBeNull();
  });

  it('keeps the display size on desktop', () => {
    const { container } = render(<KpiCards view={view} />);
    expect(container.querySelector('.kpi-amount')!.closest('[class*="value-large-variant"]')).not.toBeNull();
  });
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
