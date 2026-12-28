# Codebase Structure

Reviewed 2026-12-25.

## Core Sections (Required)

### 1) Top-Level Map

| Path | Purpose |
|------|---------|
| `app/` | Next.js pages: home dashboard, `aws/`, `gcp/`, `signin/`, `auth/callback/`, plus redirect pages for old `upload/` and `statements/` links |
| `app/components/` | Feature components; `console/` is the app shell, `charts/` the series builders, `mobile/` and `pwa/` the phone and offline pieces |
| `frontend/` | Browser code without UI: `api/`, `auth/`, `config/` (feature flags), `hooks/`, `lib/` |
| `packages/domain/src/` | Pure logic shared by browser and backend; parsers in `parsers/` |
| `backend/functions/` | One directory per handler |
| `backend/server/` | Container HTTP server, token checks, worker loop, GCP cost API, `entrypoints/` |
| `backend/shared/` | Cloud clients, records, storage keys, caching, logging |
| `lib/` | Thin re-exports of the domain package, UI helpers, and unused code from the first version ([`CONCERNS.md`](./CONCERNS.md)) |
| `deploy/gke/` | Kubernetes manifests |
| `terraform/` | One root per stack, listed below |
| `scripts/` | Builds, release and smoke scripts, migrations; `local/` is the offline stack |
| `tests/e2e/` | Playwright specs |
| `docs/` | Runbooks, plans, specs and this document set |
| `test-pdfs/` | Private statement fixtures, gitignored |

Terraform roots:

| Root | What it holds | In use |
|------|---------------|--------|
| `terraform/shared` | Statements data, Cognito, auth guard, secrets, state bucket, AWS account budget | Yes |
| `terraform/gke` | Web app hosting, DNS, CI identities, alerts, and the first cluster | Yes |
| `terraform/cluster` | One GKE cluster with its network, load balancer address and API role | Not yet: built in the move to `cashight-gke` |
| `terraform/data` | Upload and export buckets, queues, billing dataset | Yes |
| `terraform/workers` | Parser Lambdas | Yes |
| `terraform/monitoring` | Grafana dashboard | Yes |
| `terraform/legacy` | v1, retired; an apply recreates it | No |

### 2) Entry Points

- **Web app:** `app/layout.tsx` and `app/page.tsx`.
- **API in production:** `backend/server/entrypoints/api-all.ts`; routes are in `backend/server/routes.ts`.
- **Workers:** `backend/functions/parser-worker/handler.ts`, `invoice-parser-worker/handler.ts`.
- **Sign-in trigger:** `backend/functions/auth-guard/handler.ts`.
- **Local API stack:** `scripts/dev-server.ts`.

### 3) Module Boundaries

| Boundary | Belongs here | Does not |
|----------|--------------|----------|
| `packages/domain/src/parsers/` | One module per bank, masking, number formats | Storage, network |
| `packages/domain/src/banks.ts` | Everything that names a bank | |
| `packages/domain/src/*aggregations.ts`, `period.ts`, `categorize.ts` | Pure functions | I/O |
| `backend/shared/storage.ts`, `metadata.ts` | S3 keys and DynamoDB records | Request handling |
| `app/components/` | Rendering | Direct cloud calls |

### 4) Naming and Organization Rules

- Files are kebab-case; tests sit in a `__tests__/` folder in each area.
- `@/*` maps to the repository root; the domain package is imported as `@cashight/domain/<module>`.

### 5) Evidence

- `tsconfig.json`, `pnpm-workspace.yaml`, `backend/server/routes.ts`, `docs/gke.md` §1
