// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { CostBreakdown } from '@/app/components/aws-cost-explorer/cost-breakdown';
import { formatCostValue } from '@/app/components/aws-cost-explorer/cost-format';
import { CostUsageGraph } from '@/app/components/aws-cost-explorer/cost-usage-graph';
import { allowlistedOidcReturnTo } from '@/frontend/auth/return-to';

afterEach(cleanup);

it('uses currency precision and drops the sign of rounded zero', () => {
  expect(formatCostValue('1290400', 'VND')).toBe('₫1,290,400');
  expect(formatCostValue('12.5', 'USD')).toBe('$12.50');
  expect(formatCostValue('-0.000000001', 'VND')).toBe('₫0');
  expect(formatCostValue('-1', 'VND')).toBe('-₫1');
});

it('renders a provider-specific graph and breakdown using only shared report fields', () => {
  const request = {
    granularity: 'DAILY' as const,
    metric: 'NET_COST',
    chartStyle: 'STACK' as const,
    groupBy: [{ type: 'DIMENSION', key: 'SERVICE' }],
  };
  const result = {
    currencyOrUnit: 'VND',
    periods: [{ start: '2026-12-01', end: '2026-12-02', estimated: false }],
    series: [{ key: 'sql', label: 'Cloud SQL', values: ['42'], total: '42' }],
    breakdown: [{ groupValues: ['Cloud SQL'], values: ['42'], total: '42', estimated: false }],
  };
  render(
    <>
      <CostUsageGraph request={request} result={result} description="Daily net cost" />
      <CostBreakdown request={request} result={result} description="By service" />
    </>,
  );
  expect(screen.getByText('Daily net cost')).toBeTruthy();
  expect(screen.getByText('By service')).toBeTruthy();
  expect(screen.getAllByText('₫42')).toHaveLength(2);
});

it('allows exact cost explorer sign-in return paths only', () => {
  for (const path of ['/aws/cost-explorer/', '/gcp/cost-explorer/']) {
    expect(allowlistedOidcReturnTo(path)).toBe(path);
  }
  expect(allowlistedOidcReturnTo('https://evil.example/')).toBeNull();
  expect(allowlistedOidcReturnTo('/gcp/cost-explorer/?redirect=elsewhere')).toBeNull();
});
