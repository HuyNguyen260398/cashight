import type { CostExplorerReportRequest } from '@cashight/domain/aws-cost-explorer';
import { CostExplorerResultSchema } from '@cashight/domain/aws-cost-explorer';
import { z } from 'zod';

import {
  createCostResultCache,
  serializeResultChunks,
  type CostCacheDependencies,
} from '../../shared/cost-result-cache';
import type { CompleteCostExplorerResult } from './aws-adapter';

export { COST_CACHE_CHUNK_BYTES, type CostCacheMissReason } from '../../shared/cost-result-cache';
export type CostExplorerCacheDependencies = CostCacheDependencies;

const CURRENT_RESULT_TTL_SECONDS = 60 * 60;
const HISTORICAL_RESULT_TTL_SECONDS = 24 * 60 * 60;

const CompleteCostExplorerResultSchema = CostExplorerResultSchema.extend({
  breakdown: z.array(CostExplorerResultSchema.shape.breakdown.element),
  pageCount: z.number().int().positive(),
}).strict();

function nextUtcMonthStart(now: Date): string {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  const next = new Date(Date.UTC(year, month, 1));
  return next.toISOString().slice(0, 10);
}

export function selectCostResultExpiry(
  request: CostExplorerReportRequest,
  now: Date,
): number {
  const currentDate = now.toISOString().slice(0, 10);
  const currentMonthStart = `${currentDate.slice(0, 7)}-01`;
  const includesCurrentMonth =
    request.timePeriod.start < nextUtcMonthStart(now) &&
    request.timePeriod.end > currentMonthStart;
  const isCurrent = request.timePeriod.end > currentDate || includesCurrentMonth;
  return (
    Math.floor(now.getTime() / 1_000) +
    (isCurrent ? CURRENT_RESULT_TTL_SECONDS : HISTORICAL_RESULT_TTL_SECONDS)
  );
}

export function serializeCostResultChunks(result: CompleteCostExplorerResult): string[] {
  return serializeResultChunks(CompleteCostExplorerResultSchema.parse(result));
}

export function createCostExplorerCache(dependencies: CostExplorerCacheDependencies) {
  return createCostResultCache<CompleteCostExplorerResult>({
    ...dependencies,
    namespace: 'AWS',
    resultSchema: CompleteCostExplorerResultSchema,
  });
}
