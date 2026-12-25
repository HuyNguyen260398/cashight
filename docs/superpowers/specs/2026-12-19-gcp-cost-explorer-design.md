# GCP Cost Explorer Design

**Status:** Approved by the owner on 2026-12-19. Built and live; the rollout record is in [`docs/v2-gke.md`](../../v2-gke.md) §15.

**Date:** 2026-12-19

**Scope:** A GCP Cost Explorer page in Cashight (monitoring core), and secure,
keyless access from the GKE API to Google's billing data. The GCP Billing
Invoice page is a later piece of work.

Statements marked **(owner)** were decided by the owner. Statements marked
**(call)** are proposals made while writing this; change any of them in review.

## 1. Intent

Cashight's production API moved to GKE, so most of its running cost is now on
Google Cloud. The owner wants to monitor that cost inside Cashight, with pages
that serve the same purpose as the AWS Cost Explorer and Billing Invoice. **(owner)**

Today the Google numbers are read by hand in Google's Billing Reports page. The
welcome credit also hides them: the December 1–10 bill was about ₫678k of usage
and ₫0 after credits. That credit expires on 2027-03-02, so the page must show
what the project costs without it.

## 2. Goals, non-goals, anti-goals

**Goals**

- A page at `/gcp/cost-explorer/` with totals, a daily or monthly chart, a
  breakdown table, grouping and filtering by service, SKU, project or region,
  and CSV export. **(owner)**
- Read billing data with short-lived credentials that belong to the API pod. No
  service account key exists anywhere.
- Totals that match Google's own Billing Reports for the same range.

**Non-goals**

- Saved reports, forecast and period comparison. **(owner: monitoring core first)**
- The Billing Invoice page. The owner has no Google invoice yet, so no page,
  link or placeholder is added for it now. **(owner: later)**
- Tags/labels, resource-level or hourly cost, alerts (the budget in
  `terraform/v2-gke/budget.tf` already emails), and AI summaries.
- Support in v1 (Lambda) or the v2/v2-minimal EKS stacks.

**Anti-goals**

- A number that looks final when it is partial, or a blank ₫0 when the export is
  missing.
- Any change in how the AWS pages look, behave or cache.
- The billing account ID in the repository (it is public), in logs, or in an API
  response.

## 3. Constraints

- I found no Google API that returns actual costs. The supported route is
  [Cloud Billing export to BigQuery](https://docs.cloud.google.com/billing/docs/how-to/export-data-bigquery-setup).
  Google documents enabling it as console steps only.
- Export facts from that page and the
  [standard export schema](https://docs.cloud.google.com/billing/docs/how-to/export-data-bigquery-tables/standard-usage):
  - A US or EU multi-region dataset is backfilled from the start of the previous
    month when export is first enabled. Regional datasets, including
    `asia-southeast1`, are not backfilled.
  - The first backfill can take up to five days. Later data is usually there
    within a day, sometimes longer.
  - Corrections arrive as new rows. Nothing is edited in place.
  - Google's `billing-export-bigquery@system.gserviceaccount.com` becomes an
    owner of the dataset and must stay one. Table expiration must be off.
- The billing account bills in VND.
- `terraform/v2-gke` can be torn down. `terraform/v2-gke-data` is never destroyed.
- Merging to `main` releases production. Terraform is applied only after merge.
- The API request timeout is 29 s, and the pod has 250m CPU and 256 MiB.

## 4. Approaches

| | Approach | Trades off |
|---|---|---|
| **A (picked by the owner)** | Separate GCP request format, query code, routes and page. Reuse the AWS chart, number formatting, cache and CSV export, made provider-neutral. | Some parallel code; small edits to AWS files. |
| B | Add a provider field to the AWS cost explorer. | Less new code at first, but the AWS format is built on billing views, linked accounts and blended cost, which GCP lacks. Each side's changes risk the other. |
| C | A daily job copies BigQuery totals into AWS storage. | The pod needs no Google access, but there is a job to run and monitor, older data, and filters limited to what was saved. |

A keeps the working AWS page stable, follows how Google bills, and leaves a place
for Billing Invoice.

## 5. Data source and access

```text
Cloud Billing ──export──> BigQuery dataset cashight_billing_export (US)
                                     ▲ read-only, short-lived token
Browser ──Cognito token──> cashight-api pod ──> GKE metadata server
                                     │
                                     └──> DynamoDB cache, S3 CSV exports (AWS, as today)
```

**Dataset.** `cashight_billing_export`, location `US`, in project `cashight`. It
belongs to `terraform/v2-gke-data`, so a cluster teardown cannot lose history.
**(call)** That root gains the Google provider. The dataset has
`prevent_destroy`, no contents deletion on destroy, and no default table or
partition expiration. Terraform must not manage the dataset's full access list,
because Google adds its own writer to it.

**Export.** Standard usage cost only. It has service, SKU, project, region,
credits and currency, which is all this page needs. The owner enables it once in
the console, pointing at the Terraform-made dataset.

**Identity.** [Workload Identity Federation for GKE](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/workload-identity)
grants roles directly to the one Kubernetes service account:

```text
principal://iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/cashight.svc.id.goog/subject/ns/cashight/sa/cashight-api
```

| Role | Where | Why |
|---|---|---|
| `roles/bigquery.dataViewer` | the dataset only | read the export table and its metadata |
| `roles/bigquery.jobUser` | project `cashight` | run queries; gives no data access |

Both grants are non-authoritative and live in `terraform/v2-gke`, beside the AWS
identity. No Google service account is created, no key is created, and nothing
changes in the pod's service account or volumes. The overlay has no
NetworkPolicy, so the metadata server is already reachable; a later
deny-by-default policy must allow `169.254.169.252/32:988` and
`169.254.169.254/32:80`.

**User access.** The same rule as AWS costs: only a Cognito-native session, and
the backend checks it before it touches the cache or BigQuery. The existing
`canViewAwsCosts` capability drives the page's re-sign-in warning; it is not
renamed. **(call)**

**Finding the table.** The table name contains the billing account ID. The API
therefore gets only the dataset name as configuration and looks for the single
table matching `gcp_billing_export_v1_*`. It validates the name and remembers it.
No match means "export not ready"; more than one is an error, because adding two
billing accounts together would be wrong.

**Query safety.** User input reaches SQL only as bound parameters. Group and
filter columns come from a fixed list. Each query sets a 1 GiB
`maximumBytesBilled` cap and a 20 s limit. **(call)** BigQuery's
[free tier](https://cloud.google.com/bigquery/pricing) is 1 TiB of queries and
10 GiB of storage a month, so the expected cost is zero.

## 6. What the numbers mean

- **Usage cost** = sum of `cost`. This is the default and the headline.
- **Credits** = sum of `credits.amount`, zero or negative, shown as two figures:
  *promotional* (`type = PROMOTION`, the welcome credit) and *other* (free tier
  and discounts).
- **Net cost** = usage cost + all credits.
- **Cost without promotional credit** = usage cost + other credits. This is what
  the bill becomes after 2027-03-02, so it is a metric of its own. **(call)**
- All cost types are included (regular, tax, adjustment, rounding).
- Sums use exact decimal arithmetic and travel as decimal strings, as for AWS.
- The currency comes from the data. More than one currency in a result is an error.
- A day is a calendar day in `America/Los_Angeles`, taken from
  `usage_start_time`. **(call)** Google's docs don't state the Billing Reports
  timezone, but their example query uses US/Pacific. Acceptance checks it against
  Billing Reports.
- Months follow usage date, not invoice month. Invoice month belongs to the later
  Billing Invoice page.
- Every project on the billing account is included by default; the project filter
  narrows it. **(call)** Rows without a project or region show as "No project" or
  "No region".

## 7. The page

Navigation gains a "GCP budget" section below "AWS budget", with one link, Cost
Explorer. On phones a "GCP" bottom tab appears when the feature is on. The
breadcrumb says "GCP Cost Explorer", so it can't be confused with the AWS page.

```text
GCP Cost Explorer                                        [Refresh from BigQuery]
Cost and usage overview                              | Report parameters
  Usage cost   Promotional credits  Other credits    |  Date range
  ₫1,290,400   -₫1,082,000          -₫208,400        |  Granularity  Daily ▾
  Net cost ₫0  Average per day ₫67,916               |  Metric       Usage cost ▾
  Data exported through Dec 18, 09:00 UTC            |  Group by     Service ▾
Cost and usage graph             [Bar|Stacked|Line]  |  Filters
  ▇ ▇ ▆ ▇ ▇ …  top 9 groups + Other                  |   Service, SKU,
Cost and usage breakdown              [Export CSV]   |   Project, Region
  Service            Total     Dec 1   Dec 2 …       |  [Apply report]
```

(Figures above are only for illustration.)

- **Report parameters:** date range (presets: month to date, last 30 days, last
  month, last 6 months, or custom), daily or monthly, metric (usage cost, cost
  without promotional credit, net cost), group by none, service, SKU, project or
  region (one at a time), filters with several values each, and chart style.
- **Default view:** month to date, daily, usage cost, grouped by service, stacked
  bars. **(call)**
- **Limits:** up to 12 months; daily up to 92 days. **(call)**
- Filters combine as AND between fields and OR within a field.
- The overview always shows all four money figures for the chosen range and
  filters, whichever metric drives the chart and table.
- The chart shows the top nine groups plus Other; the table and CSV hold them all.
- Report state lives in the URL. Chart style changes don't run a new query.
- Layout, mobile behaviour and accessibility match the AWS page.

**States**

| Situation | What the page shows |
|---|---|
| Google-federated session | The Cognito re-sign-in warning, returning to this page |
| Export table missing | "Google hasn't delivered billing data yet", and that it can take up to five days after enabling |
| No rows in range | "No cost data for this report", never ₫0 totals |
| Range starts before the first exported day | A notice with the first day that has data |
| Range includes the last two days | Those periods are marked as estimated **(call)** |
| BigQuery refuses, is slow or fails | A clear error; a retry hint when retrying can help |

## 8. Backend

Routes, all `POST`, scope `cashight/read`, in the merged API:

| Route | Returns |
|---|---|
| `/gcp/cost-explorer/query` | overview, periods, chart series, breakdown, data freshness |
| `/gcp/cost-explorer/dimensions` | searchable filter values for one field |
| `/gcp/cost-explorer/export` | a five-minute CSV download link |

- The request and result schemas are Zod schemas in
  `packages/domain/src/gcp-cost-explorer.ts`, with their own canonical digest.
- The query cache keeps its behaviour: one hour for ranges that include the
  current month, 24 hours for closed ranges, one query at a time per report, and
  one manual refresh per report every five minutes. GCP records use their own key
  prefix. Existing AWS keys and record formats do not change.
- "No data yet" and errors are never cached.
- Errors: `COGNITO_REAUTH_REQUIRED`, `INVALID_COST_QUERY`,
  `GCP_BILLING_EXPORT_NOT_READY`, `GCP_COST_ACCESS_DENIED`,
  `GCP_COST_QUERY_BUSY`, `GCP_COST_QUERY_FAILED`. Google's error text is not
  returned or logged, since it can contain the table name.
- Without a configured dataset the routes are not registered and answer 404, so
  other deployments of the same image are unaffected.
- The BigQuery client library is the builder's choice, if it uses Application
  Default Credentials and fits the pod's memory.

## 9. Local development and release gate

- `pnpm dev:local` serves fixed GCP data, so the page, e2e tests and screenshots
  need no Google access. A real mode uses the developer's own `gcloud`
  Application Default Credentials, as the AWS page does with AWS credentials.
- `NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER` hides the page and its navigation until
  the acceptance check passes. It defaults to off.

## 10. Rollout

1. Merge the dataset, then the owner applies `terraform/v2-gke-data`.
2. The owner enables the export in the console. **Do this by 2027-01-31**: the
   backfill then still includes all of December, GKE's first month.
3. Merge and apply the two IAM grants in `terraform/v2-gke`.
4. Merge the backend and the page with the flag off.
5. When data has arrived, run the acceptance check, then turn the flag on and
   release.

Steps 1 and 2 don't depend on the page and should go first. Rollback is the flag;
removing the two grants cuts access entirely. The dataset stays either way.

## 11. Acceptance

- For one closed week, all four money figures match Billing Reports (grouped by
  service, same projects, matching credit filters) within ₫1 per service.
- The API pod can query the export table. It cannot read another dataset or write
  to this one.
- No service account key exists for this feature.
- A Google-federated session gets 403 from all three routes.
- The billing account ID appears in no committed file, API response or log line.
- The existing AWS Cost Explorer unit, e2e and smoke checks pass unchanged.

## 12. Left to the builder

File layout inside the folders above, component names, SQL shape, the client
library, test structure, and how to make the shared AWS pieces provider-neutral,
within the rule that AWS behaviour and cache records stay the same.
