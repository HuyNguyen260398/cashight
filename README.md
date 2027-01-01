<div align="center">

# Cashight

**Personal expense tracker that turns TPBank and VIB credit card PDF statements into a categorized dashboard with an AI-generated spending summary.**

<p>
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js_16-static_export-000000?logo=nextdotjs&logoColor=white">
  <img alt="React" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white">
  <img alt="Cloudscape" src="https://img.shields.io/badge/Cloudscape_Design_System-232F3E">
  <img alt="Highcharts" src="https://img.shields.io/badge/Highcharts-12-8087E8">
  <img alt="Zod" src="https://img.shields.io/badge/Zod-3E67B1?logo=zod&logoColor=white">
</p>

<p>
  <img alt="Google Kubernetes Engine" src="https://img.shields.io/badge/GKE_Autopilot-326CE5?logo=kubernetes&logoColor=white">
  <img alt="AWS Lambda" src="https://img.shields.io/badge/Lambda-FF9900?logo=awslambda&logoColor=white">
  <img alt="CloudFront" src="https://img.shields.io/badge/CloudFront-8C4FFF?logo=amazoncloudfront&logoColor=white">
  <img alt="Amazon S3" src="https://img.shields.io/badge/S3-569A31?logo=amazons3&logoColor=white">
  <img alt="DynamoDB" src="https://img.shields.io/badge/DynamoDB-4053D6?logo=amazondynamodb&logoColor=white">
  <img alt="Amazon SQS" src="https://img.shields.io/badge/SQS-FF4F8B?logo=amazonsqs&logoColor=white">
  <img alt="Amazon Cognito" src="https://img.shields.io/badge/Cognito_PKCE-DD344C?logo=amazoncognito&logoColor=white">
</p>

<p>
  <img alt="Google Gemini" src="https://img.shields.io/badge/Google_Gemini_2.5_Flash-8E75B2?logo=googlegemini&logoColor=white">
  <img alt="Terraform" src="https://img.shields.io/badge/Terraform-7B42BC?logo=terraform&logoColor=white">
  <img alt="GitHub Actions" src="https://img.shields.io/badge/GitHub_Actions-2088FF?logo=githubactions&logoColor=white">
  <img alt="Vitest" src="https://img.shields.io/badge/Vitest-6E9F18?logo=vitest&logoColor=white">
</p>

</div>

Upload a statement, get back KPI cards, category breakdowns, top merchants, and (where enabled) a natural-language overview of where the money went — across one month or rolled up by quarter or year.

## Features

- **Deterministic PDF parsers** for **TPBank and VIB** Vietnamese credit card statements — no LLM in the parse path, just regex / coordinate geometry + Zod validation. The issuing bank is **auto-detected** from the statement text, so you just drop the file in. Handles **password-protected PDFs** by trying each configured password.
- **Asynchronous upload pipeline** — the browser hashes the PDF, uploads straight to S3 through a checksum-pinned presigned URL, and polls a job record while a queue-driven worker parses it. Nothing large passes through the API.
- **Rule-based categorization** with merchant name normalization (strips locale suffixes, maps known variants to canonical names).
- **Dashboard**: KPI cards, category donut, top-merchants bar coloured by category, spending trend, installment area chart, and a transactions table with category filtering.
- **AI summary** from Google Gemini (2.5 Flash) using **anonymized aggregates only** — no card numbers, no individual transactions, no PII leaves the backend. *Currently turned off in production* (`AI_SUMMARY_ENABLED=false`); the local stack still serves it, with a canned reply unless you set a Gemini key.
- **Cloud cost dashboards**: AWS Cost Explorer, parsed AWS billing invoices, and GCP Cost Explorer over the BigQuery billing export.
- **Multi-period views**: switch between month / quarter / year; the period lives in the URL so views are shareable and survive refresh.
- **Bank filter**: the dashboard shows one bank at a time and opens on whichever bank actually has statements in the period (preferring TPB); like the period, the selection lives in the URL and survives navigation.
- **Cognito authentication** using Authorization Code + PKCE — no client secret exists in browser code — gated to a single allowlisted email.
- **Dark mode** toggle (system / light / dark) and a **mobile-first** layout designed to work at 390px and up.
- **Offline dev stack** — run the real backend handlers against file-backed fake S3 and DynamoDB with no AWS account and no sign-in.

## Architecture

Cashight is a **static SPA, an API on Kubernetes, and two queue-driven workers**, split across two clouds:

- **Web app**: a Next.js static export (`output: 'export'`) served from S3 through CloudFront. There is no Next.js server process.
- **API**: one Node 22 container on a GKE Autopilot cluster in Singapore, two replicas behind a global load balancer. It verifies Cognito access tokens itself.
- **Data and workers**: S3, DynamoDB, SQS and the two parser Lambdas on AWS. The API reaches them with short-lived credentials from workload identity federation, so no cloud keys are stored.

Pure domain logic lives in `packages/domain/`, shared by the browser bundle and the backend.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/diagrams/production/infrastructure-dark.png">
  <img alt="Production infrastructure. On AWS: CloudFront serves the web app, Cognito signs the user in, and uploads go through S3 and SQS to parser Lambdas that write to DynamoDB and S3. On Google Cloud: a load balancer and two API pods on GKE Autopilot, which reach the AWS data and the BigQuery billing export." src="./docs/diagrams/production/infrastructure.png">
</picture>

Not drawn: Route 53 (DNS), SSM Parameter Store (the PDF password), the cost export bucket and AWS Cost Explorer, which the API also queries.

### Statement upload

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/diagrams/production/upload-flow-dark.png">
  <img alt="Upload sequence. The browser asks the API for a presigned URL and uploads the PDF straight to S3. A queue message starts the parser worker, which claims the job, reads the PDF, masks the card number, validates, saves the statement and deletes the PDF. The browser polls the job until it finishes." src="./docs/diagrams/production/upload-flow.png">
</picture>

- The browser sends the PDF's SHA-256 digest first, so the presigned URL accepts only that file.
- A PDF that cannot be parsed ends the job as `FAILED` with an error code.
- A month that is already stored ends as `CONFLICT`, unless the upload was sent with `force`.
- Statements are stored at `users/{workspace}/statements/{last4}/{year}/{year}-{mm}.json`.

### Reading data

```
Dashboard
  → GET /dashboard?period=month&year=2026&month=5&bank=TPB
      → DynamoDB query for the year's statement metadata
      → S3 GetObject, five at a time, + Zod validate
      → aggregate(statements, periodSpec, { bank }) (pure rollup)
  → AggregatedView JSON → charts, cards, table

AI summary (off in production)
  → POST /summaries
      → buildSummaryPayload()            (strip to anonymized aggregates)
      → Gemini 2.5 Flash
  → summary text → browser
```

### Monitoring and access

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/diagrams/production/monitoring-access-dark.png">
  <img alt="Cloud Monitoring collects pod and load balancer metrics and probes the API every 60 seconds. It feeds the Grafana Cloud dashboards and Google alert policies that email the owner. API pods exchange a cluster token through AWS STS for the cashight-gke-api role, which reaches DynamoDB, S3 and Cost Explorer." src="./docs/diagrams/production/monitoring-access.png">
</picture>

The five dashboards are code, in [`terraform/monitoring/dashboards/`](./terraform/monitoring/dashboards/): four read Google Cloud Monitoring and one reads Amazon CloudWatch. The alerts work without Grafana. They are in `terraform/gke/monitoring.tf`, and in `terraform/data/alarms.tf` for uploads that get stuck.

The production runbook is [`docs/gke.md`](./docs/gke.md).

> [!NOTE]
> v1, the all-AWS serverless version (API Gateway and one Lambda per route), was retired on 2026-12-19. Its Terraform stays in `terraform/legacy/` so it can be recreated: see [`docs/v1-bring-back.md`](./docs/v1-bring-back.md). The pictures above come from [`docs/diagrams/production/`](./docs/diagrams/production/); the other files in `docs/diagrams/` show v1.

### Backend functions

Each handler in `backend/functions/` keeps a Lambda-style signature. In production the API container serves all the routes below.

| Handler | Responsibility |
| --- | --- |
| `uploads-api` | Creates the job record and issues the presigned upload URL |
| `upload-status-api` | Serves job state for browser polling |
| `statements-api` | Lists and deletes persisted statements |
| `dashboard-api` | Period aggregation for the dashboard |
| `session-capabilities-api` | Reports which features the signed-in session may use |
| `cost-explorer-api` | Read-only AWS Cost Explorer / Billing queries, cached in DynamoDB |
| `backend/server/gcp-cost-explorer-api` | Read-only GCP cost queries against BigQuery, cached in DynamoDB |
| `aws-invoices-api` | Lists and serves parsed AWS invoices |
| `summary-api`, `aws-invoice-summary-api` | Return the Gemini summaries; not served in production |

These run as Lambdas:

| Lambda | Responsibility |
| --- | --- |
| `parser-worker` | SQS consumer: parse → categorize → validate → persist |
| `invoice-parser-worker` | SQS consumer for uploaded AWS invoice PDFs |
| `auth-guard` | Cognito `pre_sign_up` / `pre_token_generation` trigger: enforces the email allowlist and stamps workspace claims |

### Design rules

- **S3 is the source of truth** for transactions. DynamoDB indexes metadata only — it never stores raw transaction arrays.
- **The PAN is masked to `cardLast4` at the parser boundary.** The full number is never logged, stored, or transmitted.
- **Zod validates every boundary**: parser output, S3 reads, SQS events, API JSON, and Gemini input.
- **Aggregation functions are pure** — no I/O, new objects only.
- **The API, workers and statement data run in Singapore**, for proximity to HCMC: `ap-southeast-1` on AWS and `asia-southeast1` on Google Cloud.

**Stack**: Next.js 16 (App Router, static export) · React 19 · TypeScript · Cloudscape Design System · Cloudscape chart-components (Highcharts 12) · Zod · `pdf-parse` · `@google/genai` · `oidc-client-ts` · GKE Autopilot · BigQuery · AWS Lambda (Node 22) · S3 · DynamoDB · SQS · CloudFront · Cognito · SSM Parameter Store · Terraform · Vitest · Playwright.

> [!NOTE]
> Charts use [Highcharts](https://www.highcharts.com/license) through Cloudscape's chart-components. Highcharts is free for personal and non-commercial use only; a commercial deployment of Cashight would need a Highcharts licence.

> [!TIP]
> Full architecture documentation lives in [`docs/codebase/`](./docs/codebase/): architecture, stack, structure, conventions, integrations, testing, [diagrams](./docs/codebase/DIAGRAMS.md) and [current risks](./docs/codebase/CONCERNS.md).

## Privacy

> [!IMPORTANT]
> The card PAN is masked to its last 4 digits **at the parser boundary** — the full number is never logged, stored, or transmitted. The Gemini summary endpoint receives only anonymized totals, top categories, and top merchants — never raw transaction descriptions.

## Getting started

### Prerequisites

- Node.js 22+ (CI runs Node 24; the API container and the Lambdas run Node 22)
- [pnpm](https://pnpm.io/) (pinned to `11.2.2` via `packageManager` in `package.json`)
- Optional: a [Google AI Studio](https://aistudio.google.com/) API key, for AI summaries
- AWS and Google Cloud accounts and Terraform 1.11+ — for the full stack only, not for local work

### Local development without AWS

The fastest path. No AWS account, no Cognito sign-in, no Docker:

```bash
pnpm install
pnpm dev:local   # real backend handlers over file-backed fake S3 + DynamoDB
pnpm dev         # in a second terminal
```

Visit http://localhost:3000 and drop a TPBank or VIB statement PDF on the upload page. See [`docs/local-development.md`](./docs/local-development.md) for what the stack deliberately does *not* cover (token validation, presigned-URL signing, IAM, SQS retry).

### Common commands

| Task                                | Command                              |
| ----------------------------------- | ------------------------------------ |
| Dev server                          | `pnpm dev`                           |
| Local API stack (no AWS/Cognito)    | `pnpm dev:local`                     |
| Wipe local stack data               | `pnpm dev:local:reset`               |
| Static export build                 | `pnpm build`                         |
| Verify the static export            | `pnpm verify:static`                 |
| Build Lambda bundles                | `pnpm build:lambdas`                 |
| Build container bundles             | `pnpm build:servers`                 |
| Type check                          | `pnpm tsc --noEmit`                  |
| Lint                                | `pnpm lint`                          |
| Unit tests (Vitest)                 | `pnpm test`                          |
| Browser tests (Playwright)          | `pnpm test:e2e`                      |
| Run the parser against a local PDF  | `pnpm tsx scripts/test-parser.ts`    |

Provisioning and releasing are covered in [`docs/gke.md`](./docs/gke.md). Do not run `terraform apply` in `terraform/legacy/`: that recreates v1.

### Environment variables

See [`.env.example`](./.env.example) for the full annotated list.

The `NEXT_PUBLIC_*` values are **baked into the static export at build time**, so they must be set in the build environment — not at runtime:

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_API_BASE_URL` | API base URL |
| `NEXT_PUBLIC_COGNITO_AUTHORITY` | Cognito OIDC issuer |
| `NEXT_PUBLIC_COGNITO_CLIENT_ID` | Public SPA client ID — no secret |
| `NEXT_PUBLIC_APP_ORIGIN` | App origin, used for PKCE redirect URI validation |
| `NEXT_PUBLIC_ENABLE_AWS_COST_EXPLORER`, `NEXT_PUBLIC_ENABLE_AWS_BILLING_INVOICE`, `NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER` | Turn on the cloud cost dashboards |
| `NEXT_PUBLIC_DEV_AUTH_BYPASS` | Skips Cognito sign-in for `pnpm dev:local`. Inert in production builds |

Backend values are read at runtime. In production the PDF password lives in **SSM Parameter Store** (`/cashight/prod/pdf-password`), the API's settings in [`deploy/gke/base/env.yaml`](./deploy/gke/base/env.yaml), and the workers' in `terraform/workers`. [`docs/container-runtime.md`](./docs/container-runtime.md) lists every variable. The main ones:

| Variable | Purpose |
| --- | --- |
| `STATEMENTS_BUCKET` | S3 bucket for parsed statement JSON |
| `STORAGE_REGION` / `AWS_REGION` | `ap-southeast-1` |
| `ALLOWED_EMAIL` | The single account permitted to sign in |
| `GEMINI_API_KEY` | Google AI Studio key for the summary endpoint |
| `PDF_PASSWORD` | Unlocks password-protected statement PDFs (optional). May instead be a JSON map of per-bank candidates, `{"TPB":"…","VIB":"…"}` — keys are labels, every value is tried |

## Deployment

**Merging a PR that touches the app into `main` releases it to production automatically.** Changes to only docs, Terraform or other workflows do not start a release.

| Workflow | Trigger | Purpose |
| --- | --- | --- |
| `ci.yaml` | Pull request to `main` | Audit, typecheck, lint, unit tests, Lambda and frontend builds, container image checks, Playwright |
| `gke-ci.yaml` | Pull request touching manifests, release scripts or workflows | Validate the Kubernetes manifests and release scripts |
| `tf-ci.yaml` | Pull request touching `terraform/**` | Format, validate, lint |
| `gke-release.yaml` | Push to `main` touching app or release files, or manual | Production release |

`infrastructure-deploy.yaml` (manual) applies `terraform/shared`. `application-deploy.yaml` (manual) belongs to v1.

The API is deployed with **GitOps**: the branch `deploy` holds exactly what runs, and [Argo CD](https://argo-cd.readthedocs.io) in the cluster keeps the cluster equal to it. GitHub Actions only reads the cluster.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/diagrams/gitops/gitops-architecture-dark.png">
  <img alt="GitHub Actions builds from main, pushes the image to Artifact Registry, deploys the Lambdas and web app to AWS, and commits finished manifests to the deploy branch. Argo CD in the GKE cluster reads that branch and syncs the API." src="./docs/diagrams/gitops/gitops-architecture.png">
</picture>

A release:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/diagrams/gitops/gitops-release-flow-dark.png">
  <img alt="The workflow builds the image and deploys the workers, commits to the deploy branch, and Argo CD syncs the cluster with a rolling update. If the checks pass, the web app is published; if not, a revert commit takes the cluster back." src="./docs/diagrams/gitops/gitops-release-flow.png">
</picture>

1. Build the API image and push it to Artifact Registry. Update the worker Lambdas.
2. Commit the new manifests to `deploy`. Argo CD applies them within about a minute.
3. Wait until Argo CD and the new version are healthy, then run smoke tests. A failure reverts the commit and moves the Lambdas back.
4. Build the web app, upload it to S3, invalidate CloudFront and smoke-test it.

GitHub authenticates to both clouds with OIDC, so there are no long-lived deploy keys. To roll back a release that passed its checks, revert the commit through a PR. See [`docs/gke.md`](./docs/gke.md) for the full runbook. If the cluster itself is lost: [`docs/runbooks/gke-cluster-lost.md`](./docs/runbooks/gke-cluster-lost.md).

## Project structure

```
.
├── app/                    # Next.js App Router — static page shells (client components)
│   ├── components/         # Dashboard, charts, upload; console/ = Cloudscape shell, nav, notifications
│   ├── aws/, gcp/          # Cloud cost dashboards
│   ├── upload/             # Upload page
│   ├── statements/         # Statement list
│   └── signin/, auth/      # Cognito PKCE sign-in and callback
├── frontend/
│   ├── api/                # Typed fetch client, 401 handling, summary streaming
│   ├── auth/               # Cognito PKCE session, token storage, route guard
│   └── hooks/              # use-dashboard, use-statements, use-upload-job
├── backend/
│   ├── functions/          # One directory per handler
│   ├── server/             # Container HTTP server, token checks, GCP cost API
│   └── shared/             # Auth claims, DynamoDB records, S3 keys, secrets, responses
├── packages/domain/src/    # Pure domain logic shared by browser and backend
│   ├── parsers/            # TPBank, VIB and AWS invoice parsers (mask card and account numbers)
│   ├── schemas.ts          # Zod data model
│   ├── categorize.ts       # Merchant → category rules
│   ├── aggregations.ts     # Pure month/quarter/year rollups
│   └── summary-payload.ts  # Anonymizer for the AI summary
├── deploy/gke/             # Kubernetes manifests
├── terraform/              # One directory per stack:
│   ├── cluster/            #   one GKE cluster and its load balancer
│   ├── gke/                #   web app hosting, DNS, release accounts, first cluster
│   ├── data/               #   upload buckets, queues, billing dataset
│   ├── workers/            #   parser Lambdas
│   ├── monitoring/         #   Grafana dashboards
│   ├── shared/             #   statements data, Cognito, secrets, AWS budget
│   └── legacy/             #   v1 (retired)
├── scripts/
│   ├── local/              # Offline dev stack (fake S3 + DynamoDB)
│   └── gke/                # Production release, checks, apply, go-live, cluster moves
└── docs/                   # codebase/, plans/, runbooks/, deployment guides
```

## Implementation plan

Cashight was built incrementally from a numbered plan. The steps live in [`docs/plans/`](./docs/plans/) — start at [`docs/plans/00-INDEX.md`](./docs/plans/00-INDEX.md) for the dependency graph. The plan spans the original 11-step MVP through later additions, including the [hybrid serverless migration](./docs/plans/29-hybrid-serverless-migration.md) that replaced Amplify SSR. Later work, including the [move to GKE](./docs/superpowers/plans/2026-12-01-cashight-v2-gke.md), is planned in [`docs/superpowers/`](./docs/superpowers/).
