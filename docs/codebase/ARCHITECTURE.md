# Architecture

Reviewed 2026-12-25. Production is the GKE stack; its runbook is [`docs/gke.md`](../gke.md). Diagrams: [`DIAGRAMS.md`](./DIAGRAMS.md).

## Core Sections (Required)

### 1) Architectural Style

- **Static SPA, one API container, two queue-driven workers.** The Next.js app is a static export on S3 behind CloudFront. The API is a Node 22 container on GKE Autopilot. Statement and invoice PDFs are parsed by Lambdas fed from SQS.
- **Two clouds.** The API runs on Google Cloud; the web app, data, queues, workers and sign-in run on AWS. The API reaches AWS by exchanging its Kubernetes token for a short-lived IAM role, so no cloud keys are stored.
- **GitOps for the API.** A release commits finished manifests to the branch `deploy`; Argo CD in the cluster applies them and undoes manual changes. GitHub Actions only reads the cluster. The Lambdas and the web app are still pushed by the release.
- **One set of handlers.** `backend/functions/*/handler.ts` keep a Lambda-style signature. The container server (`backend/server/`) routes HTTP requests to them, and the local dev stack runs the same code.

Constraints that shape the code:

1. **PAN hygiene.** Card numbers are masked to the last four digits in the parsers; nothing after that point sees the full number.
2. **AI gets aggregates only.** `buildSummaryPayload()` runs before any Gemini prompt. AI summaries are off in production.
3. **S3 holds the transactions.** DynamoDB indexes metadata and jobs, never transaction arrays.
4. **Zod at every boundary.** Parser output, S3 reads, queue events, API JSON and AI input.
5. **No secret in the browser.** Sign-in is Cognito Authorization Code + PKCE.

### 2) System Flow

```text
PDF upload
  browser: SHA-256, POST /uploads
  → API: PENDING_UPLOAD job in DynamoDB + presigned S3 URL (exact checksum, 5 min)
  browser: PUT PDF to S3
  → S3 event → SQS → parser-worker (Lambda)
      claim the job, check magic bytes and checksum
      extract text, detect the bank, parse, mask the PAN, categorize, validate
      write users/{workspace}/statements/{last4}/{year}/{year}-{mm}.json, then metadata
      job → SUCCEEDED | CONFLICT | FAILED
  browser: polls GET /uploads/{jobId}

Dashboard
  GET /dashboard → year's metadata from DynamoDB → statements from S3, five at a time
  → aggregate() resolves the bank and period → AggregatedView

Cloud costs
  /aws/cost-explorer/* → AWS Cost Explorer     ┐ results cached in DynamoDB,
  /gcp/cost-explorer/* → BigQuery billing export ┘ native Cognito sessions only

AI summary (off in production)
  POST /summaries with an AggregatedView → buildSummaryPayload() → Gemini → one text response
```

### 3) Layer/Module Responsibilities

| Layer or module | Owns | Must not own |
|-----------------|------|--------------|
| `packages/domain/src/` | Parsing, categorization, aggregation, periods, schemas, privacy payload | Cloud SDKs, browser or server runtime code |
| `backend/functions/*/handler.ts` | Request to domain translation, authorization, error mapping | Domain maths |
| `backend/shared/` | Cloud clients, DynamoDB records, S3 keys, secrets, caching, logging | Routing |
| `backend/server/` | HTTP server, token verification, rate limiting, draining, GCP cost API | Business rules |
| `frontend/` | Browser auth, API client, data hooks, URL state | Rendering |
| `app/` | Pages and Cloudscape components | Direct cloud calls |

### 4) Reused Patterns

| Pattern | Where | Why |
|---------|-------|-----|
| Dependency-injected handlers (`create…Handler(deps)`) | `backend/functions/`, `backend/server/gcp-cost-explorer-api/` | Tests and the local stack swap in fakes |
| Conditional writes and job claims | `claimUploadJob` in `backend/shared/metadata.ts` | A redelivered message resumes its own job; duplicates do nothing |
| Deterministic S3 keys | `backend/shared/storage.ts` | Re-uploading a month replaces it instead of duplicating it |
| Shared cost query cache | `backend/shared/cost-result-cache.ts`, `cost-query-executor.ts` | Limits paid AWS and BigQuery queries |
| Period and bank in the URL | `frontend/lib/`, `packages/domain/src/period.ts`, `banks.ts` | Views survive refresh and can be shared |

### 5) Known Architectural Risks

See [`CONCERNS.md`](./CONCERNS.md). Two are inherent to the design:

- The S3 write and the DynamoDB update are not atomic. Deterministic keys and job claims make a retry safe.
- Tokens are kept in `sessionStorage`, so a successful script injection could read them.

## Dashboard entry points and composition (Step 33, 2026-09-05)

Normal login and bare `/` open `/aws/cost-explorer/`. The existing strict OIDC return allowlist, native-Cognito AWS capability check, and feature flags remain enforced. A Google session sees the existing reauthentication prompt on Cost Explorer; this navigation change grants no additional AWS access.

The Dashboard menu starts fully expanded, with AWS budget (Cost Explorer, Billing Invoice) before Bank statements (TPB, VIB). Bank dashboards retain `/?bank=TPBank` and `/?bank=VIB`, including period query parameters and period-only bookmarks. The API still resolves an unspecified bank.

`BankStatementDashboard` composes upload above existing spending analytics and statement history below. Upload/history remain available for empty or failed analytics. `useBankStatements` fetches all validated `/statements` metadata pages atomically; `statementRows` filters by the selected bank before the table sorts/paginates at 12 rows. History spans all uploaded months for that bank. Complete metadata also supplies initial-month selection and maps a successful upload job's statement ID to its detected bank/month.

Successful uploads refresh client data and navigate to the saved statement's bank/month. Successful deletions update history and refresh analytics while retaining the selected period. Request generation/abort guards suppress stale loads, and upload callbacks cannot navigate a different active view. Refresh errors retain the previous complete metadata snapshot and offer retry. No raw statement bodies are fetched for history.

Standalone Upload/Statements UI has been removed from the sidebar, account menu, and route pages. `/upload/` and `/statements/` remain protected static redirect pages for old bookmarks, preserving query context and pointing to `#statement-upload` and `#statement-history` respectively. Empty-state actions use those inline sections and bank-preserving latest-month links.

See [Step 33](../plans/33-dashboard-consolidation.md) for exact files, verification results, operational limitations, and rollback scope. All backend contracts and persisted data are unchanged by this frontend update.

### 6) Evidence

- `backend/server/routes.ts`, `backend/server/api-all-service.ts`, `backend/server/jwt.ts`
- `backend/functions/parser-worker/handler.ts`, `backend/functions/dashboard-api/handler.ts`
- `deploy/gke/`, `terraform/gke/`, `terraform/cluster/`, `terraform/data/`, `terraform/workers/`, `terraform/shared/`
