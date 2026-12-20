import type { WorkspaceId } from '@cashight/domain/workspace';

import type { ApiError } from './api-response';
import type { CostResultCache } from './cost-result-cache';

function cooldownIso(epoch: number | undefined): string | undefined {
  if (!Number.isInteger(epoch) || epoch === undefined || epoch < 0) return undefined;
  return new Date(epoch * 1_000).toISOString();
}

export function createCostQueryExecutor<TRequest, T>(dependencies: {
  cache: CostResultCache<T>;
  query(request: TRequest): Promise<T>;
  digest(request: TRequest): Promise<string>;
  expiry(request: TRequest, now: Date): number;
  busyError(): ApiError;
  now(): Date;
  shouldCache?(result: T): boolean;
}) {
  return async function executeQuery(
    workspaceId: WorkspaceId,
    requestId: string,
    request: TRequest,
    refresh: boolean,
  ): Promise<{ digest: string; result: T; refreshCooldownUntil?: string }> {
    const digest = await dependencies.digest(request);
    const requestedAt = dependencies.now();
    const cached = await dependencies.cache.getCachedCostResult(
      workspaceId,
      digest,
      requestedAt,
    );

    if (!refresh && cached) return { digest, result: cached };

    if (refresh) {
      const claimed = await dependencies.cache.claimManualRefresh(
        workspaceId,
        digest,
        requestedAt,
      );
      if (!claimed) {
        const refreshCooldownUntil = cooldownIso(
          await dependencies.cache.getManualRefreshCooldown(workspaceId, digest),
        );
        if (cached) return { digest, result: cached, refreshCooldownUntil };
        throw dependencies.busyError();
      }
    }

    const claim = await dependencies.cache.claimQueryExecution(
      workspaceId,
      digest,
      requestId,
      requestedAt,
    );
    if (claim === 'wait') {
      const waited = await dependencies.cache.waitForCachedCostResult(workspaceId, digest);
      if (waited) return { digest, result: waited };
      throw dependencies.busyError();
    }

    try {
      const result = await dependencies.query(request);
      if (!dependencies.shouldCache || dependencies.shouldCache(result)) {
        await dependencies.cache.putCachedCostResult(
          workspaceId,
          digest,
          result,
          dependencies.expiry(request, requestedAt),
        );
      }
      const refreshCooldownUntil = refresh
        ? cooldownIso(
            await dependencies.cache.getManualRefreshCooldown(
              workspaceId,
              digest,
            ),
          )
        : undefined;
      return { digest, result, refreshCooldownUntil };
    } finally {
      await dependencies.cache.releaseQueryExecution(workspaceId, digest, requestId);
    }
  };
}
