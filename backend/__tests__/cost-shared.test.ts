import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { ApiError } from '../shared/api-response';
import { createCostCsvBytes } from '../shared/cost-csv-export';
import { createCostQueryExecutor } from '../shared/cost-query-executor';
import { createCostResultCache } from '../shared/cost-result-cache';

const digest = 'd'.repeat(64);
const now = () => new Date('2026-12-01T00:00:00Z');
const resultSchema = z.object({
  source: z.enum(['BIGQUERY', 'CACHE']),
  asOf: z.string().datetime(),
  overview: z.string().nullable(),
});
type Result = z.infer<typeof resultSchema>;
const result: Result = { source: 'BIGQUERY', asOf: now().toISOString(), overview: '12' };

function fixture(query: () => Promise<Result> = async () => result) {
  const items = new Map<string, Record<string, unknown>>();
  const client = {
    async send(command: PutCommand | GetCommand | QueryCommand | DeleteCommand) {
      if (command instanceof QueryCommand) {
        const prefix = command.input.ExpressionAttributeValues![':prefix'] as string;
        return { Items: [...items.values()].filter(item => String(item.SK).startsWith(prefix)) };
      }
      if (command instanceof PutCommand) {
        const item = command.input.Item!;
        const key = String(item.SK);
        if (items.has(key) && command.input.ExpressionAttributeValues?.[':now']) {
          throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
        }
        items.set(key, item);
        return {};
      }
      const key = String(command.input.Key!.SK);
      if (command instanceof GetCommand) return { Item: items.get(key) };
      items.delete(key);
      return {};
    },
  };
  const deps = { client, tableName: 'test', now, resultSchema };
  const cache = createCostResultCache({ ...deps, namespace: 'GCP' });
  const aws = createCostResultCache({ ...deps, namespace: 'AWS' });
  const execute = createCostQueryExecutor({
    cache, query, now,
    digest: async () => digest,
    expiry: () => now().getTime() / 1000 + 3600,
    busyError: () => new ApiError('GCP_COST_QUERY_BUSY', 503, 'busy'),
    shouldCache: value => value.overview !== null,
  });
  return { items, cache, aws, execute };
}

it('isolates GCP data, refreshes and locks from AWS with an identical digest', async () => {
  const { items, cache, aws, execute } = fixture();
  await execute('primary', 'a', {}, true);
  await cache.claimQueryExecution('primary', digest, 'b', now());
  expect([...items.keys()].sort()).toEqual([
    `GCP_QUERY_CACHE#${digest}#CHUNK#000001`, `GCP_QUERY_CACHE#${digest}#MANIFEST`,
    `GCP_QUERY_LOCK#${digest}`, `GCP_REFRESH#${digest}`,
  ]);
  expect(await aws.getCachedCostResult('primary', digest, now())).toBeUndefined();
  expect(await aws.claimManualRefresh('primary', digest, now())).toBe(true);
  expect(await aws.claimQueryExecution('primary', digest, 'c', now())).toBe('owner');
});

it('reads a GCP result as CACHE and reports the cooldown on repeated refresh', async () => {
  const { execute } = fixture();
  await execute('primary', 'a', {}, true);
  expect(await execute('primary', 'b', {}, true)).toEqual({
    digest, result: { ...result, source: 'CACHE' },
    refreshCooldownUntil: '2026-12-01T00:05:00.000Z',
  });
});

it('releases the lock and caches nothing after a query fails', async () => {
  const { execute, items } = fixture(async () => { throw new Error('failed'); });
  await expect(execute('primary', 'a', {}, false)).rejects.toThrow('failed');
  expect(items.size).toBe(0);
});

it('returns an empty report without caching it', async () => {
  const { execute, items } = fixture(async () => ({ ...result, overview: null }));
  expect((await execute('primary', 'a', {}, false)).result.overview).toBeNull();
  expect(items.size).toBe(0);
});

it.each([[true, '-12.5'], [false, "'-12.5"]] as const)(
  'protects group names and exports signed decimals with plainNumbers=%s',
  (plainNumbers, amount) => {
    const bytes = createCostCsvBytes({
      currencyOrUnit: 'VND',
      periods: [{ start: '2026-12-01', end: '2026-12-02' }],
      breakdown: [{ groupValues: ['=SUM(A1)'], total: '-12.5', values: ['-12.5'] }],
    }, { groupCount: 1, plainNumbers });
    expect(new TextDecoder().decode(bytes)).toContain(`'=SUM(A1),VND,${amount},${amount}\r\n`);
  },
);
