// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import createWrapper from '@cloudscape-design/components/test-utils/dom';

import { PeriodSelector } from '@/app/components/period-selector';

const push = vi.fn();
let search = 'period=month&year=2026&month=7&bank=VIB';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams(search),
}));

describe('PeriodSelector', () => {
  beforeEach(() => {
    push.mockClear();
    search = 'period=month&year=2026&month=7&bank=VIB';
  });

  // This project does not enable vitest globals, so Testing Library never
  // registers its automatic cleanup — without this, renders accumulate and
  // later queries match elements from earlier tests.
  afterEach(cleanup);

  // Without this the bank silently resets on every period change: you pick
  // VIB, click next month, and land back on the default bank.
  it('preserves the selected bank when stepping to the next period', async () => {
    render(<PeriodSelector current={{ type: 'month', year: 2026, month: 7 }} />);
    await userEvent.click(screen.getByLabelText('Next period'));

    expect(push).toHaveBeenCalledTimes(1);
    const url = new URLSearchParams(push.mock.calls[0][0].split('?')[1]);
    expect(url.get('bank')).toBe('VIB');
    expect(url.get('month')).toBe('8');
    expect(url.get('year')).toBe('2026');
  });

  it('preserves the selected bank when stepping to the previous period', async () => {
    render(<PeriodSelector current={{ type: 'month', year: 2026, month: 7 }} />);
    await userEvent.click(screen.getByLabelText('Previous period'));

    const url = new URLSearchParams(push.mock.calls[0][0].split('?')[1]);
    expect(url.get('bank')).toBe('VIB');
    expect(url.get('month')).toBe('6');
  });

  it('omits the bank param when the URL never had one', async () => {
    search = 'period=month&year=2026&month=7';
    render(<PeriodSelector current={{ type: 'month', year: 2026, month: 7 }} />);
    await userEvent.click(screen.getByLabelText('Next period'));

    const url = new URLSearchParams(push.mock.calls[0][0].split('?')[1]);
    expect(url.get('bank')).toBeNull();
  });

  it('drops the month param when switching to a year view', async () => {
    render(<PeriodSelector current={{ type: 'month', year: 2026, month: 7 }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Year' }));

    const url = new URLSearchParams(push.mock.calls[0][0].split('?')[1]);
    expect(url.get('period')).toBe('year');
    expect(url.get('month')).toBeNull();
    expect(url.get('bank')).toBe('VIB');
  });

  it('preserves the selected bank when switching to a quarter view', async () => {
    render(<PeriodSelector current={{ type: 'month', year: 2026, month: 7 }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Quarter' }));
    const url = new URLSearchParams(push.mock.calls[0][0].split('?')[1]);
    expect(url.get('period')).toBe('quarter');
    expect(url.get('quarter')).toBe('3');
    expect(url.get('month')).toBeNull();
    expect(url.get('bank')).toBe('VIB');
  });

  it('marks the current period type as pressed', () => {
    render(<PeriodSelector current={{ type: 'month', year: 2026, month: 7 }} />);
    expect(screen.getByRole('button', { name: 'Month' })).toHaveAttribute('aria-pressed', 'true');
  });

  // On phones the segmented control collapsed into a select with a visible
  // "Period type" label, so the bank and period dropdowns did not line up.
  describe('phone layout', () => {
    it('renders the period type as an unlabelled select, named only for assistive tech', () => {
      const { container } = render(<PeriodSelector current={{ type: 'year', year: 2026 }} layout="phone" />);
      const select = createWrapper(container).findSelect()!;
      expect(select).not.toBeNull();
      expect(select.findTrigger().getElement()).toHaveTextContent('Year');
      expect(screen.queryByText('Period type', { ignore: '[hidden], script, style' })).toBeNull();
      expect(screen.getAllByLabelText('Period type').length).toBeGreaterThan(0);
    });

    it('puts the stepper in its own full-width row', () => {
      const { container } = render(<PeriodSelector current={{ type: 'year', year: 2026 }} layout="phone" />);
      const stepper = container.querySelector('.period-filters__stepper')!;
      expect(stepper).not.toBeNull();
      expect(stepper).toHaveTextContent('2026');
      expect(stepper.querySelector('[aria-label="Previous period"]')).not.toBeNull();
      expect(stepper.querySelector('[aria-label="Next period"]')).not.toBeNull();
    });

    it('switches period type from the select and keeps the bank', async () => {
      const { container } = render(<PeriodSelector current={{ type: 'month', year: 2026, month: 7 }} layout="phone" />);
      const select = createWrapper(container).findSelect()!;
      select.openDropdown();
      select.selectOptionByValue('quarter');
      const url = new URLSearchParams(push.mock.calls[0][0].split('?')[1]);
      expect(url.get('period')).toBe('quarter');
      expect(url.get('quarter')).toBe('3');
      expect(url.get('bank')).toBe('VIB');
    });
  });
});
