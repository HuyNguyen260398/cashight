// @vitest-environment jsdom
import createWrapper from '@cloudscape-design/components/test-utils/dom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GcpReportParameters } from '@/app/components/gcp-cost-explorer/gcp-report-parameters';
import { chooseOption, dateValue, setDate } from './helpers/cloudscape-fields';

afterEach(cleanup);

const request = {
  timePeriod: { start: '2026-12-01', end: '2027-01-01' },
  granularity: 'DAILY', metric: 'USAGE_COST', groupBy: 'SERVICE', filters: {}, chartStyle: 'STACK',
} as const;

it('keeps pending changes across chart changes and applies the inclusive end date', () => {
  const props = { request, onApply: vi.fn(), loading: false, loadValues: vi.fn() };
  const view = render(<GcpReportParameters {...props} />);
  expect(dateValue('End date')).toBe('2026-12-31');
  chooseOption('Group by', 'PROJECT');
  setDate('End date', '2026-12-20');
  view.rerender(<GcpReportParameters {...props} request={{ ...request, chartStyle: 'LINE' }} />);
  expect(props.onApply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Apply report' }));
  expect(props.onApply).toHaveBeenCalledWith({
    ...request, groupBy: 'PROJECT', chartStyle: 'LINE',
    timePeriod: { start: '2026-12-01', end: '2026-12-21' },
  });
});

it('uses monthly granularity for the last six months and rejects switching back to daily', () => {
  render(<GcpReportParameters request={request} loading={false} loadValues={vi.fn()} onApply={vi.fn()} />);
  chooseOption('Date range', 'LAST_6_MONTHS');
  expect(screen.getByText('Monthly')).toBeTruthy();
  chooseOption('Granularity', 'DAILY');
  expect(screen.getByText(/limited to 92 days/)).toBeTruthy();
});

it('loads project choices on open and includes the unassigned project', async () => {
  const loadValues = vi.fn().mockResolvedValue([{ value: '', label: 'No project' }]);
  const onApply = vi.fn();
  render(<GcpReportParameters request={request} loading={false} loadValues={loadValues} onApply={onApply} />);
  expect(loadValues).not.toHaveBeenCalled();
  const select = createWrapper(document.body).findMultiselect('[data-testid="project-filter"]')!;
  act(() => select.openDropdown());
  expect(loadValues).toHaveBeenCalledTimes(1);
  await screen.findByText('No project');
  act(() => select.selectOption(1));
  expect(loadValues).toHaveBeenCalledWith('project', request.timePeriod);
  fireEvent.click(screen.getByRole('button', { name: 'Apply report' }));
  expect(onApply).toHaveBeenCalledWith({ ...request, filters: { project: [''] } });
});

it('retains a selected service label after applying the URL change', async () => {
  const props = {
    onApply: vi.fn(), loading: false,
    loadValues: vi.fn().mockResolvedValue([{ value: 'svc-1', label: 'Compute Engine' }]),
  };
  const view = render(<GcpReportParameters {...props} request={request} />);
  const select = createWrapper(document.body).findMultiselect('[data-testid="service-filter"]')!;
  act(() => select.openDropdown());
  await screen.findByText('Compute Engine');
  act(() => select.selectOption(1));
  fireEvent.click(screen.getByRole('button', { name: 'Apply report' }));
  view.rerender(<GcpReportParameters {...props} request={props.onApply.mock.calls[0][0]} />);
  expect(screen.getByText('Compute Engine')).toBeTruthy();
  expect(props.loadValues).toHaveBeenCalledTimes(1);
});
