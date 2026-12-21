'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  GcpCostDimensionValuesSchema,
  type GcpCostDimensionRequest,
  type GcpCostReportRequest,
  type GcpCostResult,
} from '@cashight/domain/gcp-cost-explorer';
import { ApiRequestError, apiFetch } from '@/frontend/api/client';
import {
  ApiErrorBodySchema,
  CostCsvExportResponseSchema,
  GcpCostQueryResponseSchema,
} from '@/frontend/api/contracts';
import { getPublicConfig } from '@/frontend/auth/config';
import { downloadExport } from '@/frontend/lib/download-export';

interface ReportState {
  loading: boolean;
  result?: GcpCostResult;
  error?: { code?: string; message: string; retryable?: boolean };
  refreshCooldownUntil?: string;
}

async function post(operation: 'query' | 'dimensions' | 'export', body: unknown, signal?: AbortSignal) {
  const response = await apiFetch(`${getPublicConfig().apiBaseUrl}/gcp/cost-explorer/${operation}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  return response.json() as Promise<unknown>;
}

async function loadValues(
  field: GcpCostDimensionRequest['field'],
  timePeriod: GcpCostDimensionRequest['timePeriod'],
) {
  const data = await post('dimensions', { field, timePeriod });
  return GcpCostDimensionValuesSchema.parse(data).items;
}

async function exportCsv(request: GcpCostReportRequest) {
  const data = await post('export', { request });
  await downloadExport(CostCsvExportResponseSchema.parse(data));
}

export function useGcpCostExplorer() {
  const [state, setState] = useState<ReportState>({ loading: true });
  const active = useRef<AbortController | null>(null);
  const current = useRef<GcpCostReportRequest | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const run = useCallback(async (request: GcpCostReportRequest, refresh = false) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    current.current = request;
    setState(previous => refresh ? { result: previous.result, loading: true } : { loading: true });
    try {
      const payload = await post('query', { request, refresh }, controller.signal);
      const { result, refreshCooldownUntil } = GcpCostQueryResponseSchema.parse(payload);
      if (!controller.signal.aborted) setState({ loading: false, result, refreshCooldownUntil });
    } catch (cause) {
      if (controller.signal.aborted) return;
      const parsed = ApiErrorBodySchema.safeParse(cause instanceof ApiRequestError ? cause.body : null);
      const error = parsed.success ? parsed.data.error : {
        message: 'Could not load Google Cloud costs. Try again.', retryable: true,
      };
      setState({ loading: false, error });
    }
  }, []);

  function refresh() {
    if (current.current) void run(current.current, true);
  }

  return { state, run, refresh, exportCsv, loadValues };
}
