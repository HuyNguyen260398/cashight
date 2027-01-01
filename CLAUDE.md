# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository state

This repo contains **Cashight**, a personal expense tracker. The application is **built and deployed** (AWS Amplify SSR). Application code lives at the repo root — `app/`, `lib/`, `components/`, etc. (no `src/` dir; scaffolded with `--no-src-dir`).

The numbered markdown files in [`docs/plans/`](./docs/plans/) (`00-INDEX.md` through `19-*.md`) are the original incremental build instructions; `docs/plans/00-INDEX.md` is the entry point and shows the step dependency graph. They document how the app was built and remain the spec of record for each unit of work.

Architecture documentation generated from the current codebase lives in [`docs/codebase/`](./docs/codebase/) (stack, structure, architecture, conventions, integrations, testing, concerns, diagrams).

When the user asks to "start", "do step N", or "continue", treat the relevant `docs/plans/NN-*.md` file as the authoritative spec for that unit of work — its **Tasks**, **Files affected**, and **Acceptance criteria** sections are the contract. Do not skip steps out of order: dependencies between steps are listed in `docs/plans/00-INDEX.md`.

## What you're building

A personal Next.js 16 (App Router, React 19) web app that:
1. Parses **Vietnamese credit card PDF statements from TPBank and VIB** with deterministic parsers (no LLM in the parse path). The issuing bank is auto-detected from marker strings in the extracted text; TPBank uses regex over `pdf-parse` line text, VIB uses coordinate-based layout extraction. Supports password-protected PDFs via the PDF password secret.
2. Categorizes transactions via a rule table, then renders a dashboard (KPI cards, category donut, top-merchants bar, spending trend, installment area chart, transactions table with category filter).
3. Streams a Gemini-generated natural-language summary of the month's spending.
4. Persists statements to S3 keyed by `statements/{cardLast4}/{year}/{year}-{mm}.json`.
5. Aggregates across statements for month / quarter / year views, with the period in the URL (`?period=quarter&year=2026&quarter=2`).
6. Gates all access behind single-user authentication (Auth.js v5: Google + AWS Cognito, one allowlisted email), with an AWS-console-style UI built on the Cloudscape Design System (light/dark modes).
7. Runs in production on GKE: the API on GKE Autopilot in `asia-southeast1`, the web app on AWS CloudFront, data on AWS in `ap-southeast-1`, at `https://cashight.nghuy.link` and `https://api.cashight.nghuy.link` (see [`docs/gke.md`](./docs/gke.md)). Every merge to `main` releases it. The API is released with GitOps: the release commits to the branch `deploy` (written only by `scripts/gke/deploy-branch.sh`), and Argo CD applies it and undoes manual `kubectl` changes. v1 (the serverless app in `terraform/legacy/`) was retired on 2026-12-19; its code stays so it can be recreated (bring back: [`docs/v1-bring-back.md`](./docs/v1-bring-back.md)).

## Commands

| Task | Command |
|---|---|
| Dev server | `pnpm dev` |
| Local API stack (no AWS, no Cognito) | `pnpm dev:local` — see [`docs/local-development.md`](./docs/local-development.md) |
| Wipe local stack data | `pnpm dev:local:reset` |
| Production build | `pnpm build` |
| Bundle the container entrypoints | `pnpm build:servers` — see [`docs/container-runtime.md`](./docs/container-runtime.md) |
| Type check | `pnpm tsc --noEmit` |
| Lint | `pnpm lint` |
| Test the parser against the sample PDF | `pnpm tsx scripts/test-parser.ts` |
| Unit tests | `pnpm test` (vitest) |
| Run a single vitest file | `pnpm test lib/__tests__/aggregations.test.ts` |
| Terraform, v1 (from `terraform/legacy/`; retired, so an apply by Infrastructure Deploy creates it again) | `terraform init` / `terraform plan` / `terraform apply` — retire / bring back: [`docs/v1-bring-back.md`](./docs/v1-bring-back.md) |
| Manifest and release-trigger checks | `bash scripts/gke/check-manifests.sh && bash scripts/gke/check-release-triggers.sh` |
| Production (GKE): data root / apply / deploy | `terraform -chdir=terraform/data apply` · `bash scripts/gke/apply.sh` (+ `terraform -chdir=terraform/workers apply`) · `gke-release.yaml` (every merge to `main`; v1's Application Deploy is dispatch-only) — see [`docs/gke.md`](./docs/gke.md) |
| Production (GKE): Grafana dashboards | `terraform -chdir=terraform/monitoring apply` — see [`docs/gke.md` §16](./docs/gke.md#16-monitoring) |
| Production (GKE): connect `kubectl` from a workstation, or open Argo CD | see [`docs/runbooks/gke-local-access.md`](./docs/runbooks/gke-local-access.md) |
| Production (GKE): is Argo CD's name closed to strangers? | `bash scripts/gke/check-argocd-access.sh [address]` — see [`docs/gke.md` §9](./docs/gke.md#9-security-notes-and-domains) |
| Production (GKE): go-live / off DNS | `bash scripts/gke/go-live.sh [--check]` · `dns_live = false` in `terraform/gke/terraform.tfvars`, then `bash scripts/gke/apply.sh` |
| Production (GKE): build / switch to / delete a cluster | `bash scripts/gke/apply-cluster.sh <name> [--plan-only]` · `bash scripts/gke/switch-cluster.sh <name> [--check \| --emergency]` · `bash scripts/gke/delete-cluster.sh "destroy <name>"` — follow [`docs/runbooks/gke-cluster-migration.md`](./docs/runbooks/gke-cluster-migration.md); a release deploys to every folder in `deploy/gke/clusters` |
| Production (GKE): the cluster or Argo CD is broken or gone | follow [`docs/runbooks/gke-cluster-lost.md`](./docs/runbooks/gke-cluster-lost.md) |

`pnpm` is pinned to `11.2.2` via `packageManager` in `package.json` so Amplify uses the same version — keep it in sync.

## Architectural conventions baked into the plan

These cut across multiple steps; deviating from them means rewriting later steps.

- **PCI hygiene.** Mask the card number to `cardLast4` **immediately** after PDF extraction. The full PAN must never appear in any log, any API response, any storage key, or any payload sent to Gemini. The parser must enforce this at its boundary.
- **AI gets aggregates only.** `/api/summarize` receives the parsed `Statement` or `AggregatedView` from the client, but the route strips it to anonymized totals/top-categories/top-merchants via `buildSummaryPayload()` before constructing the Gemini prompt. Raw transaction descriptions, names, and card numbers must not be sent.
- **`pdf-parse` requires the Node runtime.** Any route that imports it must export `runtime = 'nodejs'`. Edge runtime breaks it.
- **Bank knowledge lives in `packages/domain/src/banks.ts`** — codes, short names, detection markers, `DEFAULT_BANK`, and `?bank=` URL parsing. Adding a bank means adding a profile there plus a parser; nothing else should hard-code a bank name.
- **The dashboard views exactly one bank.** There is no combined view — totals from different cards do not add up to anything meaningful. `parseBankFromSearch()` returns `null` when `?bank=` is absent or unrecognised, meaning "not chosen"; `aggregate()` then calls `resolveBank()` to pick one that actually has statements in the period (preferring `DEFAULT_BANK`), and reports the choice back as `selectedBank`. **The resolution must stay server-side** — which banks have data is only knowable after loading the period's statements, so URL parsing cannot decide it. The UI renders the dropdown from `selectedBank`, so the highlighted bank always matches the numbers on screen. An explicit `?bank=` is always honoured, even when that bank has no statements that period.
- **`availableBanks` is computed before the bank filter**, so the dropdown keeps offering the other banks in the period. `BankSelector` also always lists its `current` bank — a select renders a blank trigger when the value has no matching option.
- **Both selectors preserve each other's URL params.** `PeriodSelector` starts from the current query string (clearing stale `month`/`quarter`) so the bank filter survives a period change, and `BankSelector` preserves the period.
- **Vietnamese number format is per-bank.** TPBank uses `.` as the thousands separator (`12.345.678` is twelve million); VIB uses `,` with a `.` decimal (`2,509,900.00`). Each conversion lives only in that bank's parser module — `parsers/tpbank.ts` and `parsers/vib-fields.ts` respectively. Do not spread it elsewhere.
- **VIB descriptions embed PII** — a masked PAN, the card-account number, and the cardholder's name. `scrubVibDescription()` strips them at the parser boundary, before the text reaches storage or the Gemini payload.
- **The VIB parser reconciles against the statement's own total-debit figure** (`Phát sinh nợ trong kỳ`) and throws when the per-row tally disagrees. A layout change fails loudly instead of silently storing wrong numbers.
- **The TPBank parser reconciles too**: previous balance plus every signed row must equal the statement balance, or it throws. Section total lines sit *below* their rows and are missing when a section is empty, so rows are labelled by the line that closes them. An installment plan paid off early sits among the purchases; it is the only VND row there charged less than its printed original amount, and it counts as an installment.
- **The DOM polyfill import must precede any `pdfjs-dist` or `pdf-parse` import** in the same module. pdfjs references `DOMMatrix` while its module body evaluates; getting this wrong crashes at import time, and only in the bundled Lambda. `lib/__tests__/pdf-dom-polyfill.test.ts` asserts the source order.
- **`dist/lambdas/parser-worker/pdf.worker.mjs` is required at runtime** by the bundled pdfjs. `scripts/build-lambdas.mjs` copies it; do not drop that step.
- **Zod at the boundary.** `StatementSchema.parse()` validates both the parser's output and anything read from S3 — treat the inferred types as trustworthy only after validation.
- **URL is the source of truth for period state.** The dashboard is a server component that reads `searchParams`; do not put period selection in React context or `useState`. This is what makes the view shareable and survives refresh.
- **Force-dynamic on data-reading pages.** `app/page.tsx` and statements API routes use `export const dynamic = 'force-dynamic'` because S3 content can change between requests.
- **Storage key derivation is the dedupe mechanism.** Key = `statements/{cardLast4}/{year}/{year}-{mm}.json`. Re-uploading the same month overwrites; S3 versioning (90-day expiry) preserves the prior version. There is no separate ID generation.
- **Aggregation functions are pure.** `lib/aggregations.ts` and `lib/dashboard-aggregations.ts` return new objects, take no I/O. The Step 08 vitest suite is the correctness baseline — update it when changing aggregation logic.
- **Region is `ap-southeast-1` everywhere.** S3 bucket, Amplify app, and the region env var (`STORAGE_REGION` in prod, `AWS_REGION` in dev) must agree. Mismatched regions cause silent S3 GET failures in production.
- **GCP Cost Explorer** lives at `/gcp/cost-explorer/`. The static build always exports the page. Set the repository variable `NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER=true` before building to enable the dashboard and navigation. Only Cognito sessions may POST to `/gcp/cost-explorer/query`, `/gcp/cost-explorer/dimensions` and `/gcp/cost-explorer/export`. Use Pacific usage days (`America/Los_Angeles`) for the default month-to-date range, grouping and cache expiry. Playwright sets `LOCAL_GCP_COST_EXPLORER=fake` to avoid BigQuery calls.
- **The UI is Cloudscape.** Pages use `@cloudscape-design/components` (imported per path, e.g. `@cloudscape-design/components/button`) inside the single `ConsoleShell` (`app/components/console/`: `AppLayout` + `TopNavigation` + `SideNavigation` + `Flashbar`). There is no Tailwind; the few app-level rules live in `app/globals.css`, colours come from `@cloudscape-design/design-tokens`. Charts use `@cloudscape-design/chart-components` with `highcharts` pinned to `^12` (the peer range) and loaded lazily via `useHighcharts()`. The light/dark class goes on `<body>` — Cloudscape defines its tokens there, so a class on `<html>` does nothing. Notifications go through `notify()` (Flashbar), not toasts. No AWS logo or AWS branding in the shell — Cashight's own name and icon only.
- **Installments are accounted separately.** They are a large chunk of the statement; the plan deliberately keeps `totalSpend` and `totalInstallments` distinct rather than double-counting. The dashboard decides how to display them. A purchase converted to installments stays in `totalSpend`, but `byCategory()` and `topMerchants()` leave it out and count only its monthly payments; each conversion credit is paired with a purchase of the same amount in the same statement.

## Data flow

```
PDF upload
  → /api/parse (Node runtime)
  → parsers/pdf-text.ts extractPdfText() (tries each candidate password)
  → banks.ts detectBank() → parsers/index.ts routes on the result
      TPBank → parsers/tpbank.ts    (regex over line text)
      VIB    → parsers/vib.ts       (coordinate-based layout rows)
      neither → UnsupportedBankError → job errorCode UNSUPPORTED_BANK
  → lib/categorize.ts (rule table)
  → StatementSchema.parse() (Zod validation)
  → lib/storage.ts saveStatement() (S3 PUT)
  → response: validated Statement

Dashboard render (server component)
  → lib/storage.ts getAllStatements() (S3 LIST + parallel GETs)
  → lib/aggregations.ts aggregate(statements, periodSpec)
  → AggregatedView passed to <Dashboard>

AI summary
  → client posts Statement/AggregatedView to /api/summarize
  → lib/summary-payload.ts buildSummaryPayload() strips to anonymized aggregates
  → lib/gemini.ts streamSummary() → Gemini 2.5 Flash
  → ReadableStream back to client
```

## Environment variables

Set in `.env.local` for dev (gitignored) and in the Amplify Console for production. See `.env.example` for the full annotated list.

- `GEMINI_API_KEY` — from Google AI Studio
- `STATEMENTS_BUCKET` — from `terraform output statements_bucket_name`
- `STORAGE_REGION` / `AWS_REGION` — `ap-southeast-1`. Prod uses `STORAGE_REGION` because Amplify reserves the `AWS_*` prefix; dev can use `AWS_REGION`. (`lib/storage.ts:getStorageRegion`)
- `PDF_PASSWORD` — optional; unlocks password-protected statement PDFs (server-only). In production the Secrets Manager value may instead be a JSON map of candidate passwords, one per bank: `{"TPB":"…","VIB":"…"}`. **The keys are labels only** — every value is tried in turn, because the PDF must be decrypted before its bank can be detected. A plain string is still accepted as a single password. Locally, `PDF_PASSWORDS` holds the same JSON and takes precedence over `PDF_PASSWORD`.
- `AUTH_SECRET` — Auth.js session secret (`npx auth secret`)
- `ALLOWED_EMAIL` — the single account permitted to sign in
- `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` — Google OAuth client
- `AUTH_COGNITO_ID` / `AUTH_COGNITO_SECRET` / `AUTH_COGNITO_ISSUER` — Cognito app client (from `terraform output`)

The app **crashes on the first S3 call if `STATEMENTS_BUCKET` is unset** — this is intentional, do not add fallback logic.

## Sample PDFs for parser development

This repository is public, so the sample statements and every real figure in them stay in the gitignored `test-pdfs/`:

- `test-pdfs/expected.json` names each PDF and holds the numbers it must parse to, plus `neverPublish`, a list of personal values. `scripts/private-fixtures.ts` reads it and defines its shape.
- `scripts/test-parser.ts` and the PDF-based vitest suites compare against that file, and skip themselves (the script stops with an error) when it is absent, as in CI.
- PDF passwords come from `PDF_PASSWORDS` / `PDF_PASSWORD` in the environment or `.env.local`, never from a tracked file.

**Never put a real amount, card digit, account number, name, email or password in a tracked file, commit message or PR.** Use made-up values such as card `5678` (TPBank) or `8765` (VIB). `lib/__tests__/private-values.test.ts` checks this locally.

What the samples cover:

- **TPBank**, May 2026, 41 transactions. Two plans paid off early count as installments.
- **VIB**, July 2026, password-protected, 3 transactions. This month is a degenerate sample: previous balance, end balance, total debit and total credit are all the same amount, so it cannot catch a label/value mix-up on its own. The parser's debit reconciliation check is the real guard.
