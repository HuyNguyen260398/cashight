'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import SegmentedControl from '@cloudscape-design/components/segmented-control';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import {
  previousPeriod,
  nextPeriod,
  periodLabel,
  quarterOf,
  type PeriodSpec,
  type PeriodType,
} from '@/lib/period';

const PERIOD_TYPES: ReadonlyArray<{ id: PeriodType; text: string }> = [
  { id: 'month', text: 'Month' },
  { id: 'quarter', text: 'Quarter' },
  { id: 'year', text: 'Year' },
];

/**
 * `inline` (desktop, page header): segmented control and stepper in one row.
 * `phone`: a period-type select and a full-width stepper, rendered as two
 * cells of the parent's `.period-filters` grid beside the bank select. The
 * segmented control collapses to a select with a visible "Period type" label
 * on narrow screens, which left it misaligned with the unlabelled bank select.
 */
export function PeriodSelector({
  current,
  layout = 'inline',
}: {
  current: PeriodSpec;
  layout?: 'inline' | 'phone';
}) {
  const router = useRouter();
  const searchParams = useSearchParams();

  function setPeriod(spec: PeriodSpec) {
    // Start from the current URL so the bank filter survives a period change —
    // rebuilding from scratch silently reset it on every next/prev click.
    // month/quarter are rewritten below, so stale ones must be cleared.
    const params = new URLSearchParams(searchParams.toString());
    params.delete('month');
    params.delete('quarter');
    params.set('period', spec.type);
    params.set('year', String(spec.year));
    if (spec.type === 'month') {
      params.set('month', String(spec.month));
    } else if (spec.type === 'quarter') {
      params.set('quarter', String(spec.quarter));
    }
    router.push(`/?${params}`);
  }

  function toType(newType: PeriodType): PeriodSpec {
    switch (newType) {
      case 'year':
        return { type: 'year', year: current.year };
      case 'quarter':
        return {
          type: 'quarter',
          year: current.year,
          quarter:
            current.type === 'quarter'
              ? current.quarter
              : current.type === 'month'
                ? quarterOf(current.month)
                : quarterOf(new Date().getMonth() + 1),
        };
      case 'month':
        // A year/quarter spec carries no specific month, so fall back to the
        // current calendar month. Round-trips like month→quarter→month do not
        // restore the original month — this is intentional.
        return {
          type: 'month',
          year: current.year,
          month: current.type === 'month' ? current.month : new Date().getMonth() + 1,
        };
    }
  }

  const previous = (
    <Button
      variant="icon"
      iconName="angle-left"
      ariaLabel="Previous period"
      onClick={() => setPeriod(previousPeriod(current))}
    />
  );
  const next = (
    <Button
      variant="icon"
      iconName="angle-right"
      ariaLabel="Next period"
      onClick={() => setPeriod(nextPeriod(current))}
    />
  );

  if (layout === 'phone') {
    const selected = PERIOD_TYPES.find((option) => option.id === current.type)!;
    return (
      <>
        <Select
          ariaLabel="Period type"
          selectedOption={{ value: selected.id, label: selected.text }}
          options={PERIOD_TYPES.map((option) => ({ value: option.id, label: option.text }))}
          onChange={({ detail }) => setPeriod(toType(detail.selectedOption.value as PeriodType))}
        />
        <div className="period-filters__stepper">
          {previous}
          <Box fontWeight="bold" textAlign="center">
            {periodLabel(current)}
          </Box>
          {next}
        </div>
      </>
    );
  }

  return (
    <SpaceBetween direction="horizontal" size="xs" alignItems="center">
      <SegmentedControl
        label="Period type"
        selectedId={current.type}
        options={[...PERIOD_TYPES]}
        onChange={({ detail }) => setPeriod(toType(detail.selectedId as PeriodType))}
      />
      <SpaceBetween direction="horizontal" size="xxs" alignItems="center">
        {previous}
        <Box fontWeight="bold" textAlign="center" display="inline-block">
          <span style={{ display: 'inline-block', minWidth: 96 }}>{periodLabel(current)}</span>
        </Box>
        {next}
      </SpaceBetween>
    </SpaceBetween>
  );
}
