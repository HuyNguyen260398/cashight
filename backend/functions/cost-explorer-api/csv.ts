import {
  CostExplorerReportRequestSchema,
  type CostExplorerReportRequest,
} from '@cashight/domain/aws-cost-explorer';
import type { WorkspaceId } from '@cashight/domain/workspace';

import {
  createCostCsvBytes,
  createCostCsvStore,
  type CostCsvExporterDependencies,
} from '../../shared/cost-csv-export';
import type { CompleteCostExplorerResult } from './aws-adapter';

export type { CostCsvExporterDependencies, CostCsvExportResponse } from '../../shared/cost-csv-export';

export function createCostCsv(
  result: CompleteCostExplorerResult,
  rawRequest: CostExplorerReportRequest,
): Uint8Array {
  const request = CostExplorerReportRequestSchema.parse(rawRequest);
  return createCostCsvBytes(result, { groupCount: request.groupBy.length, plainNumbers: false });
}

export function createCostCsvExporter(dependencies: CostCsvExporterDependencies) {
  const store = createCostCsvStore(dependencies);
  return {
    exportCsv(
      workspaceId: WorkspaceId,
      digest: string,
      result: CompleteCostExplorerResult,
      request: CostExplorerReportRequest,
    ) {
      return store.store({
        workspaceId,
        digest,
        body: createCostCsv(result, request),
        filePrefix: 'cashight-cost-explorer',
      });
    },
  };
}
