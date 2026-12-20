'use client';

import { useState } from 'react';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Multiselect from '@cloudscape-design/components/multiselect';
import SpaceBetween from '@cloudscape-design/components/space-between';
import {
  GcpCostReportRequestSchema, type GcpCostDimensionRequest, type GcpCostReportRequest,
} from '@cashight/domain/gcp-cost-explorer';
import { defaultGcpCostRequest, shiftGcpDay } from '@/frontend/lib/gcp-cost-explorer-url';
import { DateField, SelectField } from '../aws-cost-explorer/fields';

type Field = GcpCostDimensionRequest['field'];
type Period = GcpCostDimensionRequest['timePeriod'];
type Option = { value: string; label: string };
type Props = {
  request: GcpCostReportRequest;
  onApply(request: GcpCostReportRequest): void;
  loadValues(field: Field, timePeriod: Period): Promise<Option[]>;
  loading: boolean;
};

const fields = ['service', 'sku', 'project', 'region'] as const;
const labels = { service: 'Service', sku: 'SKU', project: 'Project', region: 'Region' };

function Filter({ field, timePeriod, selected, onChange, loadValues, disabled, knownLabels }: {
  field: Field;
  timePeriod: Period;
  selected: string[];
  onChange(values: string[]): void;
  loadValues: Props['loadValues'];
  disabled: boolean;
  knownLabels?: Option[];
}) {
  const [options, setOptions] = useState<Option[]>([]);
  const [status, setStatus] = useState<'pending' | 'loading' | 'finished' | 'error'>('pending');
  const label = labels[field];
  return (
    <FormField label={label}>
      <Multiselect
        data-testid={field + '-filter'}
        ariaLabel={label}
        disabled={disabled}
        placeholder="All"
        filteringType="auto"
        filteringAriaLabel={'Search ' + label}
        options={options}
        selectedOptions={selected.map(value => options.find(option => option.value === value) ??
          knownLabels?.find(option => option.value === value) ??
          { value, label: value || 'No ' + field })}
        onChange={({ detail }) => onChange(detail.selectedOptions.map(option => option.value ?? ''))}
        onLoadItems={() => {
          if (status === 'loading' || status === 'finished') return;
          setStatus('loading');
          loadValues(field, timePeriod).then(items => {
            setOptions(items);
            setStatus('finished');
          }).catch(() => setStatus('error'));
        }}
        statusType={status}
        loadingText="Loading values"
        errorText="Could not load values"
        recoveryText="Retry"
        empty="No values available"
        noMatch="No matching values"
        deselectAriaLabel={option => 'Remove ' + option.label}
      />
    </FormField>
  );
}

function presets() {
  const month = defaultGcpCostRequest().timePeriod;
  function previousMonths(count: number) {
    const date = new Date(month.start);
    date.setUTCMonth(date.getUTCMonth() - count);
    return { start: date.toISOString().slice(0, 10), end: month.start };
  }
  return [
    { value: 'MONTH_TO_DATE', label: 'Month to date', period: month },
    { value: 'LAST_30_DAYS', label: 'Last 30 days', period: { start: shiftGcpDay(month.end, -30), end: month.end } },
    { value: 'LAST_MONTH', label: 'Last month', period: previousMonths(1) },
    { value: 'LAST_6_MONTHS', label: 'Last 6 months', period: previousMonths(6) },
    { value: 'CUSTOM', label: 'Custom', period: null },
  ];
}

export function GcpReportParameters(props: Props) {
  const key = JSON.stringify({ ...props.request, chartStyle: undefined });
  // Keep labels when Apply resets the form. Options themselves are loaded
  // for the current range on open, so old choices cannot leak into a new range.
  const [labels, setLabels] = useState<Partial<Record<Field, Option[]>>>({});
  const loadValues: Props['loadValues'] = async (field, period) => {
    const items = await props.loadValues(field, period);
    setLabels(previous => ({ ...previous, [field]: items }));
    return items;
  };
  return <ParametersForm key={key} {...props} loadValues={loadValues} labels={labels} />;
}

function ParametersForm({ request, onApply, loadValues, loading, labels }: Props & {
  labels: Partial<Record<Field, Option[]>>;
}) {
  const [draft, setDraft] = useState(request);
  const [end, setEnd] = useState(() => shiftGcpDay(request.timePeriod.end, -1));
  const ranges = presets();
  const [preset, setPreset] = useState(() => ranges.find(({ period }) =>
    period?.start === request.timePeriod.start && period.end === request.timePeriod.end)?.value ?? 'CUSTOM');
  const timePeriod = { start: draft.timePeriod.start, end: shiftGcpDay(end, 1) };
  const result = GcpCostReportRequestSchema.safeParse({ ...draft, timePeriod, chartStyle: request.chartStyle });
  return (
    <Container header={<Header variant="h2">Report parameters</Header>}>
      <SpaceBetween size="m">
        <SelectField label="Date range" value={preset} options={ranges} onChange={value => {
          setPreset(value);
          const period = ranges.find(range => range.value === value)?.period;
          if (period) {
            setDraft({ ...draft, timePeriod: period, granularity: value === 'LAST_6_MONTHS' ? 'MONTHLY' : draft.granularity });
            setEnd(shiftGcpDay(period.end, -1));
          }
        }} />
        <DateField label="Start date" value={timePeriod.start} onChange={start => {
          setPreset('CUSTOM');
          setDraft({ ...draft, timePeriod: { ...timePeriod, start } });
        }} />
        <DateField label="End date" description="Inclusive, Pacific time" value={end} onChange={value => {
          setPreset('CUSTOM');
          setEnd(value);
        }} />
        <SelectField label="Granularity" value={draft.granularity} options={[
          { value: 'DAILY', label: 'Daily' }, { value: 'MONTHLY', label: 'Monthly' },
        ]} onChange={granularity => setDraft({ ...draft, granularity })} />
        <SelectField label="Metric" value={draft.metric} options={[
          { value: 'USAGE_COST', label: 'Usage cost' },
          { value: 'COST_WITHOUT_PROMOTIONS', label: 'Cost without promotional credit' },
          { value: 'NET_COST', label: 'Net cost' },
        ]} onChange={metric => setDraft({ ...draft, metric })} />
        <SelectField label="Group by" value={draft.groupBy} options={[
          { value: 'NONE', label: 'None' },
          { value: 'SERVICE', label: 'Service' },
          { value: 'SKU', label: 'SKU' },
          { value: 'PROJECT', label: 'Project' },
          { value: 'REGION', label: 'Region' },
        ]} onChange={groupBy => setDraft({ ...draft, groupBy })} />
        <Header variant="h3">Filters</Header>
        {fields.map(field => (
          <Filter key={field + timePeriod.start + timePeriod.end} field={field} timePeriod={timePeriod}
            knownLabels={labels[field]} loadValues={loadValues} disabled={!result.success && result.error.issues[0].path[0] !== 'filters'}
            selected={draft.filters[field] ?? []} onChange={values => {
              const filters = { ...draft.filters };
              if (values.length) filters[field] = values;
              else delete filters[field];
              setDraft({ ...draft, filters });
            }} />
        ))}
        {!result.success && <div role="alert">{result.error.issues[0].message}</div>}
        <Button variant="primary" loading={loading} disabled={!result.success}
          onClick={() => { if (result.success) onApply(result.data); }}>
          Apply report
        </Button>
      </SpaceBetween>
    </Container>
  );
}
