# Technology Stack

Reviewed 2026-12-25. Exact versions are in `package.json` and `pnpm-lock.yaml`; this page lists only what is worth knowing beyond them.

## Core Sections (Required)

### 1) Runtime Summary

| Area | Value | Evidence |
|------|-------|----------|
| Language | TypeScript 6, strict | `tsconfig.json` |
| Web app | Next.js 16 static export, React 19 | `next.config.ts` |
| API | Node 22 container, distroless, linux/amd64, on GKE Autopilot | `Dockerfile`, `deploy/cashight/overlays/v2-gke/` |
| Workers | Node 22 Lambdas | `terraform/v2-workers/workers.tf` |
| CI | Node 24 | `.github/workflows/ci.yaml` |
| Package manager | pnpm 11.2.2, pinned | `packageManager` in `package.json` |

### 2) Production Dependencies

| Dependency | Role | Note |
|------------|------|------|
| `@cloudscape-design/*` | All UI | Imported per path |
| `highcharts` 12 | Charts, through Cloudscape chart-components | Free for non-commercial use only |
| `oidc-client-ts` | Browser sign-in (PKCE) | |
| `aws-jwt-verify` | Access token checks in the API | |
| `@aws-sdk/*` | S3, DynamoDB, SQS, SSM, Cost Explorer, Billing | Upgrade all together (#216) |
| `@google-cloud/bigquery` | GCP billing export queries | |
| `@aws-lambda-powertools/*` | Logs, metrics and traces | |
| `@opentelemetry/*` | Container telemetry | Inactive in production: no collector endpoint is set |
| `pdf-parse`, `pdfjs-dist` | PDF text extraction | `pdfjs-dist` is pinned to the version `pdf-parse` uses |
| `@google/genai` | Gemini summaries | Off in production |
| `zod` | Boundary validation | |

### 3) Development Toolchain

| Tool | Purpose |
|------|---------|
| Vitest, Testing Library, jsdom | Unit and component tests |
| Playwright | Browser tests |
| ESLint 9 with `eslint-config-next` | Lint |
| esbuild | Lambda and container bundles (`scripts/build-lambdas.mjs`, `build-servers.mjs`) |
| tsx | TypeScript scripts and the local API stack |
| Terraform 1.11+ | Infrastructure on both clouds |

### 4) Key Commands

```bash
pnpm install --frozen-lockfile
pnpm dev:local               # local API stack, no cloud accounts
pnpm dev                     # web app
pnpm tsc --noEmit && pnpm lint && pnpm test
pnpm test:e2e
pnpm build && pnpm verify:static
pnpm build:lambdas && pnpm build:servers
```

### 5) Environment and Config

- **Web app:** `NEXT_PUBLIC_*` values are baked in at build time, from GitHub repository variables in the release.
- **API:** `deploy/cashight/overlays/v2-gke/env.yaml`. Every variable is described in [`docs/container-runtime.md`](../container-runtime.md).
- **Workers:** environment set in `terraform/v2-workers/workers.tf`.
- **Secrets:** SSM Parameter Store, read at runtime.
- **Local:** `.env.local`; see `.env.example`.

### 6) Evidence

- `package.json`, `pnpm-workspace.yaml`, `next.config.ts`, `Dockerfile`, `.github/workflows/`
