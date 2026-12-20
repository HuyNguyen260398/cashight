import { z } from 'zod';
import {
  GcpCostDimensionRequestSchema, GcpCostDimensionValuesSchema,
  GcpCostReportRequestSchema, GcpCostResultSchema, gcpCostExpiry, gcpCostQueryDigest,
  type GcpCostReportRequest, type GcpCostResult,
} from '@cashight/domain/gcp-cost-explorer';
import { ApiError, errorResponse, jsonResponse } from '../../shared/api-response';
import { authorizeRequest } from '../../shared/auth-claims';
import { dynamoDocumentClient, s3Client } from '../../shared/clients';
import { requiredEnvironmentValue } from '../../shared/config';
import { createCostCsvBytes, createCostCsvStore } from '../../shared/cost-csv-export';
import { createCostQueryExecutor } from '../../shared/cost-query-executor';
import { createCostResultCache, type CostResultCache } from '../../shared/cost-result-cache';
import { getAuthorizedUser } from '../../shared/metadata';
import { createBigQueryWarehouse, GcpCostAdapter, GcpCostAdapterError } from './adapter';

const exportBody = z.strictObject({ request: GcpCostReportRequestSchema });
const queryBody = exportBody.extend({ refresh: z.boolean().optional() });

export interface GcpCostApiDependencies {
  getAuthorizedUser(sub: string): Promise<unknown>;
  adapter: Pick<GcpCostAdapter, 'query' | 'listValues'>;
  cache: CostResultCache<GcpCostResult>;
  store: ReturnType<typeof createCostCsvStore>;
  now?: () => Date;
}

function invalidQuery() {
  return new ApiError('INVALID_COST_QUERY', 400, 'The GCP cost report is invalid.');
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  if (typeof body !== 'string') throw invalidQuery();
  try {
    return schema.parse(JSON.parse(body));
  } catch {
    throw invalidQuery();
  }
}

// Never forward Google error text or causes. They can identify the billing account.
function publicError(error: unknown) {
  if (error instanceof ApiError) return error;
  if (error instanceof GcpCostAdapterError) {
    if (error.code === 'GCP_BILLING_EXPORT_NOT_READY') {
      return new ApiError(error.code, 424, "Google hasn't delivered billing data yet.");
    }
    if (error.code === 'GCP_COST_ACCESS_DENIED') {
      return new ApiError(error.code, 403, "The API can't read the Google billing export.");
    }
  }
  return new ApiError('GCP_COST_QUERY_FAILED', 502, 'The GCP cost query failed.',
    error instanceof GcpCostAdapterError && error.retryable);
}

export function createGcpCostApiHandler(deps: GcpCostApiDependencies) {
  const execute = createCostQueryExecutor<GcpCostReportRequest, GcpCostResult>({
    cache: deps.cache,
    query: async request => GcpCostResultSchema.parse(await deps.adapter.query(request)),
    digest: gcpCostQueryDigest,
    expiry: gcpCostExpiry,
    now: deps.now ?? (() => new Date()),
    shouldCache: result => result.overview !== null,
    busyError: () => new ApiError('GCP_COST_QUERY_BUSY', 503,
      'This report is already running. Try again shortly.', true),
  });

  return async (event: unknown) => {
    const { path, httpMethod, body, requestContext } = event as {
      path?: string; httpMethod?: string; body?: unknown; requestContext?: { requestId?: string };
    };
    const requestId = requestContext?.requestId || 'unknown';
    try {
      const operation = /^\/gcp\/cost-explorer\/(query|dimensions|export)\/?$/.exec(path ?? '')?.[1];
      if (!operation) throw new ApiError('NOT_FOUND', 404, 'GCP Cost Explorer route not found.');
      if (httpMethod !== 'POST') throw new ApiError('METHOD_NOT_ALLOWED', 405, 'Method not allowed.');
      const { authorization } = await authorizeRequest(event, 'cashight/read', deps);
      if (authorization.authProvider !== 'COGNITO') {
        throw new ApiError('COGNITO_REAUTH_REQUIRED', 403, 'Sign in with Cognito to access GCP Cost Explorer.');
      }
      if (operation === 'dimensions') {
        const items = await deps.adapter.listValues(parseBody(GcpCostDimensionRequestSchema, body));
        return jsonResponse(200, GcpCostDimensionValuesSchema.parse({ items }));
      }

      const { workspaceId } = authorization;
      if (operation === 'query') {
        const { request, refresh } = parseBody(queryBody, body);
        return jsonResponse(200, await execute(workspaceId, requestId, request, refresh ?? false));
      }
      const { request } = parseBody(exportBody, body);
      const { result, digest } = await execute(workspaceId, requestId, request, false);
      const csv = createCostCsvBytes(result, {
        groupCount: request.groupBy === 'NONE' ? 0 : 1, plainNumbers: true,
      });
      return jsonResponse(200, await deps.store.store({
        workspaceId, digest, body: csv, filePrefix: 'cashight-gcp-cost',
      }));
    } catch (error) {
      return errorResponse(publicError(error), requestId);
    }
  };
}

export function productionGcpHandler(env: Record<string, string | undefined>) {
  // Delay resolving required settings until the server has validated its configuration.
  let handler: ReturnType<typeof createGcpCostApiHandler> | undefined;
  return async (event: unknown) => {
    if (!handler) {
      const tableName = requiredEnvironmentValue('TABLE_NAME', env);
      const config = {
        projectId: requiredEnvironmentValue('GCP_BILLING_PROJECT', env),
        datasetId: requiredEnvironmentValue('GCP_BILLING_DATASET', env),
      };
      handler = createGcpCostApiHandler({
        getAuthorizedUser: sub => getAuthorizedUser(dynamoDocumentClient, tableName, sub),
        adapter: new GcpCostAdapter({ ...config, warehouse: createBigQueryWarehouse(config) }),
        cache: createCostResultCache<GcpCostResult>({
          client: dynamoDocumentClient, tableName, namespace: 'GCP', resultSchema: GcpCostResultSchema,
        }),
        store: createCostCsvStore({ s3: s3Client, bucket: requiredEnvironmentValue('EXPORT_BUCKET', env) }),
      });
    }
    return handler(event);
  };
}
