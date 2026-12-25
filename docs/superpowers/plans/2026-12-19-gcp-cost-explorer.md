# GCP Cost Explorer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Cognito-only `/gcp/cost-explorer/` page that shows Google Cloud cost from the billing export in BigQuery, read without any stored key.

**Architecture:** Cloud Billing exports to a BigQuery dataset in `terraform/v2-gke-data`. The `cashight-api` pod reads it as its own Kubernetes identity through Workload Identity Federation, behind new `/gcp/cost-explorer/*` routes. GCP has its own contract, adapter and page; the AWS cache, CSV, chart, table and page layout become provider-neutral and are shared.

**Tech Stack:** TypeScript, Zod, `@google-cloud/bigquery` 9.x, DynamoDB, S3, Next.js 16, Cloudscape, Terraform (google ~> 8.0, aws ~> 6.0), vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-19-gcp-cost-explorer-design.md`

> **As built:** this is the original plan, kept as history; its checkboxes were not ticked. The GCP API code is in `backend/server/gcp-cost-explorer-api/`, not `backend/functions/` as written below.

## Global Constraints

- The repository is public. The billing account ID (and so the export table name) never appears in a committed file, log line, error or API response. Tests use `000000-AAAAAA-111111`.
- No Google service account and no key is created for this feature.
- AWS behaviour, cache keys (`AWS_QUERY_CACHE#`, `AWS_REFRESH#`, `AWS_QUERY_LOCK#`) and record formats stay the same. Existing AWS tests pass with no edits to their assertions.
- Dataset `cashight_billing_export`, location `US`, project `cashight`. Standard usage cost export only.
- Days are calendar days in `America/Los_Angeles`, from `usage_start_time`. Ranges are start-inclusive, end-exclusive.
- Money travels as decimal strings and is added with exact arithmetic, never as JavaScript floats.
- Range at most 12 months; daily at most 92 days. Query cap `1073741824` bytes, 20 s limit.
- User input reaches SQL only as bound parameters.
- Terraform is applied only after merge, by the owner, with the plan shown first. Never enable the page flag before Task 10 passes.
- Work goes on branches from `main`, one PR per group: **PR A** = Tasks 1–2, **PR B** = Tasks 3–6, **PR C** = Tasks 7–9. Task 10 is operations plus a docs PR. Merging to `main` releases production.
- Full check before each PR: `pnpm tsc --noEmit && pnpm lint && pnpm test`.

## Review Focus

1. The export table exists but has no rows yet (Google creates it before the first load): the page says data isn't delivered yet, not ₫0. → Task 4
2. Credits cancel usage exactly, or leave a tiny negative remainder: net shows `₫0`, not `-₫0`. → Task 8
3. A group's net cost is negative: it keeps its place in the top nine by size, and its CSV amount stays a number (the AWS CSV writer prefixes a leading `-` with `'`). → Tasks 4, 5
4. It is already the new month in UTC but still the old month in Pacific time: the default range and the cache lifetime follow Pacific time. → Tasks 3, 5
5. A rare SKU, project or region has an empty value: it shows as "No project"/"No region", and filtering by it works, including after a URL reload. → Tasks 4, 8

## File Structure

| File | Responsibility |
|---|---|
| `terraform/v2-gke-data/billing_export.tf` | the dataset |
| `terraform/v2-gke/billing_access.tf` | the two grants |
| `packages/domain/src/gcp-cost-explorer.ts` | request/result schemas, dates, digest |
| `backend/shared/decimal.ts` | exact decimal strings (moved from the AWS adapter) |
| `backend/shared/cost-result-cache.ts` | provider-neutral DynamoDB cache |
| `backend/shared/cost-csv-export.ts` | provider-neutral CSV bytes and S3 download link |
| `backend/shared/cost-query-executor.ts` | cache → refresh claim → lock → query |
| `backend/functions/gcp-cost-explorer-api/{adapter,sql,handler}.ts` | BigQuery access, SQL text, HTTP |
| `app/components/cost-explorer/` | layout and reauth warning shared by both pages |
| `app/components/gcp-cost-explorer/` | GCP dashboard, overview, parameters |
| `frontend/hooks/use-gcp-cost-explorer.ts`, `frontend/lib/gcp-cost-explorer-url.ts` | client state, URL |

---

### Task 1: Billing export dataset

**Files:**
- Create: `terraform/v2-gke-data/billing_export.tf`
- Modify: `terraform/v2-gke-data/{versions,providers,variables,main,outputs}.tf`, `terraform/v2-gke-data/tests/data.tftest.hcl`, `terraform/v2-gke-data/.terraform.lock.hcl`, `docs/v2-gke.md`

**Interfaces:**
- Produces: output `billing_export_dataset_id` (`"cashight_billing_export"`); variable `project_id` (string, default `"cashight"`).

- [ ] **Step 1: Write the failing test** in `data.tftest.hcl` (add `mock_provider "google" {}` beside the AWS mock)

```hcl
run "billing_export_dataset" {
  command = plan

  assert {
    condition = (
      google_bigquery_dataset.billing_export.dataset_id == "cashight_billing_export" &&
      google_bigquery_dataset.billing_export.location == "US" &&
      google_bigquery_dataset.billing_export.delete_contents_on_destroy == false &&
      google_bigquery_dataset.billing_export.default_table_expiration_ms == null &&
      google_bigquery_dataset.billing_export.default_partition_expiration_ms == null
    )
    error_message = "US multi-region (backfilled), never emptied, never expiring"
  }
}
```

- [ ] **Step 2: Run it to see it fail:** `terraform -chdir=terraform/v2-gke-data init -backend=false && terraform -chdir=terraform/v2-gke-data test`. Expected: FAIL, resource not declared.
- [ ] **Step 3: Add the `google ~> 8.0` provider** (project `var.project_id`, default labels `project = "cashight"`, `environment = "v2-gke-data"`, `managed-by = "terraform"`) **and the dataset** with `lifecycle { prevent_destroy = true }`. Declare no `access` block: Google adds its own writer, and a managed access list would remove it. Say so in a comment.
- [ ] **Step 4: Run `terraform -chdir=terraform/v2-gke-data test` and `terraform fmt -recursive -check terraform`.** Expected: all pass, no diff.
- [ ] **Step 5: Document** in `docs/v2-gke.md` a new section "15. Google billing export": why US, that this root now also needs Google Application Default Credentials, the console steps of Task 10 Step 2, and that the export service account must stay a dataset owner.
- [ ] **Step 6: Commit** `feat(gke-data): BigQuery dataset for the Google billing export`

### Task 2: Keyless read access for the API pod

**Files:**
- Create: `terraform/v2-gke/billing_access.tf`
- Modify: `terraform/v2-gke/main.tf` (add `bigquery.googleapis.com`), `terraform/v2-gke/tests/v2_gke.tftest.hcl`

**Interfaces:**
- Consumes: `local.data.billing_export_dataset_id`.

- [ ] **Step 1: Write the failing tests.** Add `billing_export_dataset_id = "cashight_billing_export"` to the data-root override and `bigquery.googleapis.com` to `project_services_never_disabled` (now eleven services). Override `data.google_project.this` with number `407242879910`.

```hcl
run "billing_export_access" {
  command = plan

  assert {
    condition = (
      google_bigquery_dataset_iam_member.api_billing_read.dataset_id == "cashight_billing_export" &&
      google_bigquery_dataset_iam_member.api_billing_read.role == "roles/bigquery.dataViewer" &&
      google_project_iam_member.api_bigquery_jobs.role == "roles/bigquery.jobUser"
    )
    error_message = "read one dataset, run jobs, nothing else"
  }

  assert {
    condition = alltrue([
      for m in [google_bigquery_dataset_iam_member.api_billing_read.member, google_project_iam_member.api_bigquery_jobs.member] :
      m == "principal://iam.googleapis.com/projects/407242879910/locations/global/workloadIdentityPools/cashight.svc.id.goog/subject/ns/cashight/sa/cashight-api"
    ])
    error_message = "both grants name exactly the cashight-api service account"
  }
}
```

- [ ] **Step 2: Run `terraform -chdir=terraform/v2-gke test`.** Expected: FAIL, resources not declared.
- [ ] **Step 3: Add the two `*_iam_member` resources** (non-authoritative; the project is shared), depending on the cluster so its identity pool exists.
- [ ] **Step 4: Run the tests and `terraform fmt -recursive -check terraform`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(gke): let the API pod read the billing export`, then open **PR A**. The two grants ship with the dataset (the spec listed them as a later step) because they are harmless before data arrives. The PR description gives the apply order: `terraform/v2-gke-data`, then `scripts/v2-gke/apply.sh`. After merge, do Task 10 Steps 1–2 at once; the backfill can take five days.

### Task 3: GCP cost contract

**Files:**
- Create: `packages/domain/src/gcp-cost-explorer.ts`
- Modify: `packages/domain/package.json` (export `./gcp-cost-explorer`)
- Test: `lib/__tests__/gcp-cost-explorer.test.ts`

**Interfaces (produces):**

```ts
GcpCostReportRequestSchema; type GcpCostReportRequest = {
  timePeriod: { start: string; end: string };            // YYYY-MM-DD, end exclusive
  granularity: 'DAILY' | 'MONTHLY';
  metric: 'USAGE_COST' | 'COST_WITHOUT_PROMOTIONS' | 'NET_COST';
  groupBy: 'NONE' | 'SERVICE' | 'SKU' | 'PROJECT' | 'REGION';
  filters: { service?: string[]; sku?: string[]; project?: string[]; region?: string[] }; // ids; '' = none
  chartStyle: 'BAR' | 'STACK' | 'LINE';
};
GcpCostResultSchema; type GcpCostResult = {
  source: 'BIGQUERY' | 'CACHE'; asOf: string;            // asOf = newest export_time
  firstAvailableDay: string; currencyOrUnit: string; estimated: boolean;
  overview: { usageCost; promotionalCredits; otherCredits; netCost; average: string } | null; // null = no rows
  periods: { start: string; end: string; estimated: boolean }[];
  series: { key: string; label: string; values: string[]; total: string }[];   // at most 10
  breakdown: { groupValues: string[]; values: string[]; total: string; estimated: boolean }[];
};
GcpCostDimensionRequestSchema; type GcpCostDimensionRequest = { field: 'service'|'sku'|'project'|'region'; timePeriod };
GcpCostDimensionValuesSchema: { items: { value: string; label: string }[] }    // at most 1000
GcpCostErrorCodeSchema: the six codes of spec §8
pacificDate(now: Date): string
gcpReportPeriods(request, now: Date): GcpCostResult['periods']
gcpCostQueryDigest(request): Promise<string>             // sha-256 hex
gcpCostExpiry(request, now: Date): number                // epoch seconds
```

`average` is the active metric's total divided by the number of periods. Filters hold at most 100 values each, 256 characters per value; schemas are `.strict()`.

- [ ] **Step 1: Write the failing tests**

```ts
it('uses the Pacific day, not the UTC day', () => {
  expect(pacificDate(new Date('2027-01-01T05:00:00Z'))).toBe('2026-12-31');
  expect(pacificDate(new Date('2026-07-01T07:00:00Z'))).toBe('2026-07-01');
});
it('limits ranges', () => {
  expect(parse({ granularity: 'DAILY', start: '2026-10-01', end: '2027-01-01' }).success).toBe(true);  // 92 days
  expect(parse({ granularity: 'DAILY', start: '2026-09-30', end: '2027-01-01' }).success).toBe(false);
  expect(parse({ granularity: 'MONTHLY', start: '2026-01-01', end: '2027-01-01' }).success).toBe(true);
  expect(parse({ granularity: 'MONTHLY', start: '2025-12-31', end: '2027-01-01' }).success).toBe(false);
});
it('marks periods that include today or yesterday as estimated', () => {
  const periods = gcpReportPeriods(daily('2026-12-16', '2026-12-20'), new Date('2026-12-19T20:00:00Z'));
  expect(periods.map((p) => p.estimated)).toEqual([false, false, true, true]);
});
it('splits partial months at month boundaries', () => {
  expect(gcpReportPeriods(monthly('2026-11-15', '2026-12-20'), NOW).map((p) => [p.start, p.end]))
    .toEqual([['2026-11-15', '2026-12-01'], ['2026-12-01', '2026-12-20']]);
});
it('has one digest for reordered filter values and any chart style', async () => {
  expect(await gcpCostQueryDigest({ ...base, filters: { service: ['b', 'a'] }, chartStyle: 'LINE' }))
    .toBe(await gcpCostQueryDigest({ ...base, filters: { service: ['a', 'b'] }, chartStyle: 'STACK' }));
});
it('caches one hour while December is current in Pacific time, 24 h once closed', () => {
  const december = monthly('2026-12-01', '2027-01-01');
  const at = (iso: string) => gcpCostExpiry(december, new Date(iso)) - Date.parse(iso) / 1000;
  expect(at('2027-01-01T05:00:00Z')).toBe(3600);
  expect(at('2027-01-02T20:00:00Z')).toBe(3600);   // closed, but rows for Dec 31 may still arrive
  expect(at('2027-01-05T20:00:00Z')).toBe(86400);
});
```

- [ ] **Step 2: Run `pnpm test lib/__tests__/gcp-cost-explorer.test.ts`.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Expiry is 3600 when the range overlaps the current Pacific month or ends after `pacificDate(now)` minus 3 days, otherwise 86400. The module stays free of Node-only imports (the browser uses it): hash with `crypto.subtle`, as `aws-cost-canonical.ts` does.
- [ ] **Step 4: Run the test and `pnpm tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(domain): GCP cost report contract`

### Task 4: BigQuery adapter

**Files:**
- Create: `backend/shared/decimal.ts`, `backend/functions/gcp-cost-explorer-api/sql.ts`, `backend/functions/gcp-cost-explorer-api/adapter.ts`
- Modify: `backend/functions/cost-explorer-api/aws-adapter.ts`, `package.json`, `pnpm-lock.yaml`
- Test: `backend/__tests__/gcp-cost-adapter.test.ts`, `backend/__tests__/decimal.test.ts`

**Interfaces:**
- Consumes: Task 3 types and `gcpReportPeriods`.
- Produces:

```ts
// decimal.ts: moved unchanged; aws-adapter re-exports addDecimalStrings
addDecimalStrings, sumDecimalStrings, compareDecimalStrings, divideDecimalString
// sql.ts
buildCostSql(table: string, request: GcpCostReportRequest): { query: string; params: Record<string, unknown> }
buildCoverageSql(table: string): string
buildDimensionSql(table: string, request: GcpCostDimensionRequest): { query: string; params: Record<string, unknown> }
// adapter.ts
interface BillingWarehouse {
  listTables(): Promise<string[]>;
  run(query: string, params: Record<string, unknown>): Promise<Record<string, unknown>[]>;
}
createBigQueryWarehouse(config: { projectId: string; datasetId: string }): BillingWarehouse
class GcpCostAdapterError extends Error { code: GcpCostErrorCode; retryable: boolean }
class GcpCostAdapter {
  constructor(deps: { warehouse: BillingWarehouse; projectId: string; datasetId: string; now?: () => Date });
  query(request: GcpCostReportRequest): Promise<GcpCostResult>;
  listValues(request: GcpCostDimensionRequest): Promise<{ value: string; label: string }[]>;
}
```

The cost query is the part the tests alone don't pin down:

```sql
SELECT FORMAT_DATE('%F', day) AS day, group_key, ANY_VALUE(group_label) AS group_label, currency,
       CAST(SUM(cost) AS STRING) AS cost, CAST(SUM(promo) AS STRING) AS promo, CAST(SUM(other) AS STRING) AS other
FROM (
  SELECT DATE(usage_start_time, 'America/Los_Angeles') AS day, <key> AS group_key, <label> AS group_label, currency,
    CAST(cost AS NUMERIC) AS cost,
    IFNULL((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(credits) c WHERE c.type = 'PROMOTION'), 0) AS promo,
    IFNULL((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(credits) c WHERE IFNULL(c.type, '') != 'PROMOTION'), 0) AS other
  FROM `<project>.<dataset>.<table>`)
WHERE day >= DATE(@start) AND day < DATE(@end) [AND <filter key> IN UNNEST(@service|@sku|@project|@region)]
GROUP BY day, group_key, currency
```

| Field | Key | Label |
|---|---|---|
| service | `IFNULL(service.id, '')` | `service.description` |
| sku | `IFNULL(sku.id, '')` | `sku.description` followed by ` (service.description)` |
| project | `IFNULL(project.id, '')` | `project.id`, or `No project` |
| region | `IFNULL(location.region, '')` | `location.region`, or `No region` |

Filter keys are computed inside the subquery, because the outer query can't see the source columns. The coverage query returns the first Pacific usage day, `MAX(export_time)` as ISO text, and the newest row's currency. Run both queries in parallel.

- [ ] **Step 1: Write the failing tests** with a fake `BillingWarehouse`

```ts
const TABLE = 'gcp_billing_export_v1_000000_AAAAAA_111111';
it('finds the standard table and ignores the detailed one', ...)      // SQL names TABLE, not gcp_billing_export_resource_v1_*
it.each([[[]], [['cloud_pricing_export']]])('reports NOT_READY without an export table', ...)  // GCP_BILLING_EXPORT_NOT_READY
it('reports NOT_READY when the table has no rows yet', ...)           // coverage exported_through null → same code
it('refuses two export tables', ...)                                  // GCP_COST_QUERY_FAILED, retryable false
it('looks the table up again after a miss, once after a hit', ...)
it('binds filter values and never writes them into the SQL', () => {
  const { query, params } = buildCostSql('p.d.t', withFilters({ service: ["x' OR 1=1 --"], project: [''] }));
  expect(query).not.toContain('OR 1=1');
  expect(params).toMatchObject({ service: ["x' OR 1=1 --"], project: [''] });
});
it('computes the four figures exactly', () => {
  // rows: cost '100.1', promo '-60.05', other '-40.05'  and  cost '0.2', promo '0', other '0'
  expect(result.overview).toMatchObject({ usageCost: '100.3', promotionalCredits: '-60.05', otherCredits: '-40.05', netCost: '0.2' });
});
it('uses usage + other credits for COST_WITHOUT_PROMOTIONS and all credits for NET_COST', ...)
it('fills days without rows with "0"', ...)
it('keeps the nine largest groups by absolute total, then Other', ...)  // 11 groups, one at -500: it is in series; breakdown has 11; series totals add up to the metric total
it('returns overview null, series [] and breakdown [] when the range has no rows', ...)
it('rejects a result with two currencies', ...)                       // GCP_COST_QUERY_FAILED
it('maps Google errors without their text', ...)
// 403 → GCP_COST_ACCESS_DENIED; 404 → GCP_BILLING_EXPORT_NOT_READY; timeout, 429 and 5xx → GCP_COST_QUERY_FAILED retryable;
// anything else → GCP_COST_QUERY_FAILED not retryable. error.message never contains TABLE.
```

- [ ] **Step 2: Run `pnpm test backend/__tests__/gcp-cost-adapter.test.ts`.** Expected: FAIL, module not found.
- [ ] **Step 3: Move the decimal helpers** and run `pnpm test backend/__tests__/cost-explorer-aws-adapter.test.ts`. Expected: PASS, test file unedited. `parseDecimal` throws a plain `Error` in the shared file; the AWS adapter keeps turning it into `INVALID_COST_QUERY`.
- [ ] **Step 4: Implement `sql.ts` and `adapter.ts`.** Accept only tables matching `/^gcp_billing_export_v1_[0-9A-F]{6}_[0-9A-F]{6}_[0-9A-F]{6}$/`. `createBigQueryWarehouse` uses `new BigQuery({ projectId })` (Application Default Credentials), `location: 'US'`, `maximumBytesBilled: '1073741824'`, `jobTimeoutMs: 20000`, and gives up after 20 s itself.
- [ ] **Step 5: Run both new tests, `pnpm tsc --noEmit` and `pnpm build:servers`.** Expected: PASS, and `dist/servers/api-all/index.js` is built.
- [ ] **Step 6: Commit** `feat(gcp-cost): read the billing export from BigQuery`

### Task 5: Provider-neutral cache, CSV and query execution

**Files:**
- Create: `backend/shared/cost-result-cache.ts`, `backend/shared/cost-csv-export.ts`, `backend/shared/cost-query-executor.ts`
- Modify: `backend/functions/cost-explorer-api/{cache,csv,handler}.ts` (thin wrappers with the same exports)
- Test: `backend/__tests__/cost-shared.test.ts`

**Interfaces (produces):**

```ts
createCostResultCache<T extends { asOf: string; source: string }>(deps: {
  client; tableName: string; namespace: 'AWS' | 'GCP'; resultSchema: z.ZodType<T>;
  now?; sleep?; random?; onCacheMiss?;
}): CostResultCache<T>      // the same seven methods as createCostExplorerCache today
createCostCsvBytes(result: CsvCostResult, options: { groupCount: number; plainNumbers: boolean }): Uint8Array
createCostCsvStore(deps): { store(input: { workspaceId; digest; body: Uint8Array; filePrefix: string }): Promise<CostCsvExportResponse> }
createCostQueryExecutor<TRequest, T>(deps: {
  cache: CostResultCache<T>; query(request: TRequest): Promise<T>; digest(request: TRequest): Promise<string>;
  expiry(request: TRequest, now: Date): number; busyError(): ApiError; now(): Date;
}): (workspaceId, requestId: string, request: TRequest, refresh: boolean) => Promise<{ digest; result: T; refreshCooldownUntil?: string }>
```

Keys and record types are `${namespace}_QUERY_CACHE#…`, `${namespace}_REFRESH#…`, `${namespace}_QUERY_LOCK#…`, `${namespace}_QUERY_CACHE_MANIFEST` and `_CHUNK`.

- [ ] **Step 1: Write the failing tests**

```ts
it('keeps GCP and AWS records apart for the same digest', ...)         // put in GCP; the AWS cache misses; every GCP SK starts with 'GCP_'
it('round-trips a GCP result and reports source CACHE', ...)
it('writes negative amounts as numbers only with plainNumbers', () => {
  expect(csv({ total: '-12.5', plainNumbers: true })).toContain(',-12.5');
  expect(csv({ total: '-12.5', plainNumbers: false })).toContain(",'-12.5");   // AWS output unchanged
});
it('still neutralises formula text in group names', ...)               // group '=SUM(A1)' → "'=SUM(A1)" in both modes
it('releases the query lock when the query throws, and caches nothing', ...)
it('returns the cached result with the cooldown when a refresh is claimed twice', ...)
```

- [ ] **Step 2: Run `pnpm test backend/__tests__/cost-shared.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Move the code** out of the AWS files; the AWS wrappers pass `namespace: 'AWS'`, `plainNumbers: false` and file prefix `cashight-cost-explorer`.
- [ ] **Step 4: Run `pnpm test backend/__tests__ scripts/local`.** Expected: PASS, with `git diff --stat main -- backend/__tests__/cost-explorer-*` empty.
- [ ] **Step 5: Commit** `refactor(cost): share cache, CSV export and query execution`

### Task 6: GCP cost API and local data

**Files:**
- Create: `backend/functions/gcp-cost-explorer-api/handler.ts`, `scripts/local/gcp-cost.ts`
- Modify: `backend/server/routes.ts`, `backend/server/api-all-service.ts`, `scripts/local/handlers.ts`, `deploy/cashight/overlays/v2-gke/env.yaml`, `scripts/v2-gke/check-overlay.sh`, `.env.example`, `docs/local-development.md`
- Test: `backend/__tests__/gcp-cost-api.test.ts`, plus `server-routes.test.ts`, `api-all-service.test.ts`

**Interfaces:**
- Consumes: Tasks 3–5.
- Produces: handler name `gcpCostExplorer`; `createGcpCostApiHandler(deps)`; responses `{ digest, result, refreshCooldownUntil? }` (query), `{ items }` (dimensions), `{ downloadUrl, expiresAt, fileName }` (export). Bodies: `{ request, refresh? }`, a `GcpCostDimensionRequest`, `{ request }`.

| Code | Status | Message |
|---|---|---|
| `COGNITO_REAUTH_REQUIRED` | 403 | Sign in with Cognito to access GCP Cost Explorer. |
| `INVALID_COST_QUERY` | 400 | The GCP cost report is invalid. |
| `GCP_BILLING_EXPORT_NOT_READY` | 424 | Google hasn't delivered billing data yet. |
| `GCP_COST_ACCESS_DENIED` | 403 | The API can't read the Google billing export. |
| `GCP_COST_QUERY_BUSY` | 503, retryable | This report is already running. Try again shortly. |
| `GCP_COST_QUERY_FAILED` | 502, retryable as the adapter says | The GCP cost query failed. |

- [ ] **Step 1: Write the failing tests**

```ts
it.each(['query', 'dimensions', 'export'])('refuses a Google session on %s before any cache or BigQuery call', ...)
it('answers BIGQUERY first and CACHE second for the same report', ...)
it('maps each adapter error to the table above', ...)
it('never puts the export table name in a response or log line', ...)    // adapter throws with TABLE in its cause
it('exports grouped rows with file name cashight-gcp-cost-YYYY-MM-DD.csv', ...)
it('rejects GET and unknown subpaths', ...)                              // 405, 404
// server-routes: POST /gcp/cost-explorer/query → gcpCostExplorer, readsBody true; /gcp, /gcp/cost-explorer and /gcp/cost-explorer/query/x → no route
// api-all-service: handler present only when GCP_BILLING_DATASET is set; existing ALL_HANDLERS expectations unchanged
```

- [ ] **Step 2: Run the three test files.** Expected: FAIL.
- [ ] **Step 3: Implement the handler and registration.** Config: `GCP_BILLING_PROJECT` and `GCP_BILLING_DATASET`; when the dataset is set, the project joins `requiredEnv`. Keep one adapter per process, so the table name and the Google token are reused.
- [ ] **Step 4: Add local data.** `LOCAL_GCP_COST_EXPLORER=real` uses `GcpCostAdapter` with the developer's own credentials; anything else serves fixed VND figures for `Compute Engine`, `Kubernetes Engine` and `Networking`, with promotional and other credits, honouring range, granularity, group and metric.
- [ ] **Step 5: Add both variables to the v2-gke overlay** (`cashight`, `cashight_billing_export`) and make `check-overlay.sh` compare the dataset with `billing_export_dataset_id`.
- [ ] **Step 6: Run the full check, `bash scripts/platform/check-gke-manifests.sh`, and `pnpm build:servers`.** Expected: PASS.
- [ ] **Step 7: Commit** `feat(gcp-cost): cost explorer API`, then open **PR B**. Merge only after PR A is applied. After the release, check both pods are Ready with no restarts and peak memory stays under 256 MiB.

### Task 7: Share the page pieces

**Files:**
- Create: `app/components/cost-explorer/cost-report-layout.tsx` (with the CSS module moved beside it), `app/components/cost-explorer/cognito-reauth-warning.tsx`, `frontend/lib/download-export.ts`
- Modify: `app/components/aws-cost-explorer/{cost-explorer-dashboard,cost-usage-graph,cost-breakdown,cognito-reauth-warning}.tsx`, `app/components/aws-cost-explorer/cost-format.ts`, `app/components/charts/cost-series.ts`, `frontend/hooks/use-cost-explorer.ts`, `frontend/auth/return-to.ts`
- Test: `app/__tests__/cost-report-shared.test.tsx`

**Interfaces (produces):**

```ts
interface CostChartRequest { granularity: 'MONTHLY'|'DAILY'|'HOURLY'; metric: string; groupBy: { type: string; key: string }[]; chartStyle: ChartStyle; showForecast?: boolean }
// CostUsageGraph and CostBreakdown take request: CostChartRequest, a result with only the fields they read,
// optional forecast/comparison, and description?: string (default: today's AWS text)
<CostReportLayout title description actions parameters report notices />   // owns the drawer, Escape, phone layout and the show/hide button
<CognitoReauthWarning heading body returnTo />                             // the AWS file keeps its name and props, wrapping this
downloadExport(exported: { downloadUrl: string; fileName: string }): Promise<void>
OIDC_RETURN_ROUTES = ['/aws/cost-explorer/', '/gcp/cost-explorer/']
```

- [ ] **Step 1: Write the failing tests**

```tsx
it('formats VND without decimals and USD with two', () => {
  expect(formatCostValue('1290400', 'VND')).toBe('₫1,290,400');
  expect(formatCostValue('12.5', 'USD')).toBe('$12.50');
});
it('graph and breakdown accept a report with only the shared fields', ...)
it('accepts /gcp/cost-explorer/ as a sign-in return route and still refuses others', ...)   // 'https://evil.example/' → null
```

- [ ] **Step 2: Run the test.** Expected: FAIL (VND shows `.00`).
- [ ] **Step 3: Extract and generalise.** In `formatCostValue`, drop the fixed two-digit options so each currency uses its own default.
- [ ] **Step 4: Run `pnpm test app frontend` and `pnpm test:e2e tests/e2e/aws-cost-explorer.spec.ts tests/e2e/aws-billing-invoice.spec.ts tests/e2e/mobile.spec.ts`.** Expected: PASS, with no AWS test edited.
- [ ] **Step 5: Commit** `refactor(cost-ui): share the cost report layout and panels`

### Task 8: The GCP page

**Files:**
- Create: `app/gcp/cost-explorer/page.tsx`, `app/components/gcp-cost-explorer/{gcp-cost-dashboard,gcp-cost-overview,gcp-report-parameters}.tsx`, `frontend/hooks/use-gcp-cost-explorer.ts`, `frontend/lib/gcp-cost-explorer-url.ts`
- Modify: `frontend/api/contracts.ts`, `frontend/config/features.ts`
- Test: `frontend/__tests__/gcp-cost-explorer-url.test.ts`, `app/__tests__/gcp-cost-dashboard.test.tsx`

**Interfaces:**
- Consumes: Tasks 3, 6, 7; `useSessionCapabilities().data.canViewAwsCosts`.
- Produces:

```ts
isGcpCostExplorerEnabled(): boolean            // NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER === 'true'
defaultGcpCostRequest(now?: Date): GcpCostReportRequest
parseGcpCostSearch(search: string, fallback: GcpCostReportRequest): GcpCostReportRequest   // invalid → fallback
serializeGcpCostSearch(request): URLSearchParams   // start,end,granularity,metric,group,chart; repeated service,sku,project,region
useGcpCostExplorer(): { state; run(request); refresh(); exportCsv(request); loadValues(field, timePeriod) }
```

Copy fixed by the spec: title "GCP Cost Explorer"; button "Refresh from BigQuery"; tiles "Usage cost", "Promotional credits", "Other credits", "Net cost", "Average per day"/"Average per month"; "Data exported through {date} UTC"; metric options "Usage cost", "Cost without promotional credit", "Net cost".

- [ ] **Step 1: Write the failing tests**

```tsx
it('defaults to the Pacific month to date, daily, usage cost by service, stacked', () => {
  expect(defaultGcpCostRequest(new Date('2027-01-01T05:00:00Z'))).toMatchObject({
    timePeriod: { start: '2026-12-01', end: '2027-01-01' }, granularity: 'DAILY',
    metric: 'USAGE_COST', groupBy: 'SERVICE', filters: {}, chartStyle: 'STACK' });
});
it('round-trips every field through the URL, including an empty project filter', ...)   // filters { project: [''], service: ['a','b'] }
it('shows net cost ₫0, not -₫0', ...)                                  // netCost '-0.000000001'
it('shows all four figures whichever metric is active', ...)
it('explains a missing export', ...)                                   // NOT_READY → /Google hasn't delivered billing data yet/ and /five days/
it('shows "No cost data for this report" and no ₫0 tile when overview is null', ...)
it('warns when the range starts before firstAvailableDay', ...)        // /Data starts on Nov 1, 2026/
it('does not query again when only the chart style changes', ...)
it('offers the Cognito sign-in to a Google session and sends no cost request', ...)   // returnTo '/gcp/cost-explorer/'
```

- [ ] **Step 2: Run both files.** Expected: FAIL.
- [ ] **Step 3: Implement.** Presets and the date fields treat the shown end date as included and convert to the exclusive end. Filters are Cloudscape `Multiselect`s with built-in text filtering, loading values when opened. Format overview money with `signDisplay: 'negative'`, which drops the sign of a rounded zero.
- [ ] **Step 4: Run both files and `pnpm tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(gcp-cost): GCP Cost Explorer page`

### Task 9: Navigation, flag and end-to-end checks

**Files:**
- Modify: `app/components/console/{nav-model,bottom-tabs,console-shell}.ts*`, `scripts/verify-static-export.mjs`, `scripts/smoke-serverless.mjs`, `playwright.config.ts`, `.github/workflows/v2-gke-release.yaml`, `.env.example`, `CLAUDE.md`
- Create: `tests/e2e/gcp-cost-explorer.spec.ts`
- Test: `app/__tests__/nav-model.test.ts`, `app/__tests__/bottom-tabs.test.tsx`, `scripts/__tests__/v2-gke-release.test.ts`

**Interfaces:** produces `navItemsFor(flags: { gcpCostExplorer: boolean }): SideNavigationProps.Item[]`; `NAV_ITEMS` stays the list without GCP. `tabsFor` gains an optional `gcpCostExplorer`; tab id `gcp`, text `GCP`, icon `globe`.

- [ ] **Step 1: Write the failing tests**

```ts
it('adds GCP budget between AWS budget and Bank statements only when enabled', ...)
it('names the GCP page apart from the AWS one', () => {
  expect(activeHrefFor('/gcp/cost-explorer', q(''))).toBe('/gcp/cost-explorer/');
  expect(pageLabelFor('/gcp/cost-explorer/')).toBe('GCP Cost Explorer');
  expect(pageLabelFor('/aws/cost-explorer/')).toBe('Cost Explorer');
});
it('adds a GCP tab last when enabled', ...)       // ids banks, statements, upload, aws, gcp; '/gcp/cost-explorer/' lights gcp
// release workflow: NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER: "${{ vars.NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER || 'false' }}"
```

E2E, at 1440 px and at phone width: the four panels appear; grouping by region changes the request and the URL; a reload keeps the report; CSV downloads; switching chart style sends no request; nothing overflows the phone width with five tabs.

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Playwright's servers get `LOCAL_GCP_COST_EXPLORER=fake` and the page flag set to `true`. The page is always exported, so add it to the static-export list and the HTML smoke check. Add no authenticated BigQuery smoke: late billing data must not roll back a release. Update `CLAUDE.md` with the routes, the flag and the Pacific-day rule.
- [ ] **Step 4: Run the full check, `pnpm build && pnpm verify:static`, then `pnpm test:e2e`.** Expected: PASS. Look at the page in light and dark mode beside the AWS page.
- [ ] **Step 5: Commit** `feat(gcp-cost): navigation and release flag`, then open **PR C**. Merge with the repository variable unset, so the page stays hidden.

### Task 10: Turn it on

Operations. Each live step needs the owner's go-ahead.

- [ ] **Step 1 (after PR A merges): Apply.** The owner reviews and applies `terraform/v2-gke-data`, then runs `bash scripts/v2-gke/apply.sh`. Expected: one dataset; then two grants and one enabled API; follow-up plans are clean apart from the known `advanced_datapath_observability_config` drift.
- [ ] **Step 2 (owner, same day, no later than 2027-01-31): Enable the export.** Google Cloud console → Billing → Billing export → Standard usage cost → Edit settings → project `cashight`, dataset `cashight_billing_export` → Save. It needs Billing Account Costs Manager or Administrator.
- [ ] **Step 3 (up to five days later): Check delivery.** `bq ls cashight:cashight_billing_export` lists one `gcp_billing_export_v1_*` table. Don't paste its name anywhere public. Its first day is 2026-11-01 if Step 2 happened in December, or 2026-12-01 if in January.
- [ ] **Step 4 (after PR B): Check access from a throwaway pod** running as `cashight/cashight-api`: a query on the export works; `CREATE TABLE` in the dataset is refused; reading a second, temporary dataset is refused. Delete the temporary dataset and pod.
- [ ] **Step 5: Compare with Billing Reports.** Run `LOCAL_GCP_COST_EXPLORER=real pnpm dev:local` for one closed week, grouped by service, and compare usage cost, promotional credits, other credits and net cost. Expected: within ₫1 per service. If the days are offset, change the timezone in the SQL and in `pacificDate`, then compare again.
- [ ] **Step 6: Check the limits.** A Google-federated session gets 403 from all three routes; `gcloud iam service-accounts list` shows no new account; API logs since the PR B release contain no `gcp_billing_export`.
- [ ] **Step 7: Set `NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER=true`** as a repository variable and run `v2-gke-release.yaml`. Expected: the page works at `https://cashight.nghuy.link/gcp/cost-explorer/`, and the AWS page is unchanged.
- [ ] **Step 8: Record the results** in `docs/v2-gke.md` §15 and open a docs PR. Rollback: set the variable to `false` and release.
