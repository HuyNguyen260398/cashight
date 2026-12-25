# Codebase Concerns

Reviewed 2026-12-25 against `main` and the production stack in [`docs/v2-gke.md`](../v2-gke.md).

## Core Sections (Required)

### 1) Top Risks (Prioritized)

| Severity | Concern | Evidence | Impact | Suggested action |
|----------|---------|----------|--------|------------------|
| High | Production base images get no automatic updates. Dependabot targets the `cashight-v2` branch, which has not changed since 2026-11-15, while production builds from `main` | `.github/dependabot.yml` (docker entry), `Dockerfile` | Node and distroless security fixes never reach the production image | Point the docker entry at `main` |
| High | Dependabot security alerts and updates are disabled on GitHub | Repository settings | A new vulnerability is only noticed when `pnpm audit` fails the next PR | Enable alerts |
| Medium | Real-statement parser tests do not run in CI, because the PDFs are private | `describe.skipIf` in `lib/__tests__/tpbank.test.ts`, `parse-dispatch.test.ts`, `backend/__tests__/parser-parity.test.ts` | A parser regression can pass CI and release automatically | Add synthetic fixtures, or run the suite locally before merging parser changes |
| Medium | The PDF stack depends on a DOM polyfill loading before pdfjs, and on a worker file whose version must match | `packages/domain/src/pdf-dom-polyfill.ts`, `scripts/build-lambdas.mjs`, `pdfjs-dist` ignored in `.github/dependabot.yml` | A dependency bump can break every upload | Keep the pin and the CI container PDF check; test an upload after any change |
| Medium | Production spans two clouds, with statements on AWS and the API on Google | `docs/v2-gke.md` §1, §9 | An outage or trust misconfiguration on either side takes the app down | Accepted; keep the uptime alert and the off-DNS steps current |
| Medium | Bringing v1 back is the documented fallback but has never been tested end to end | `docs/v1-bring-back.md` | The fallback may fail when it is needed | Rehearse it once, or stop relying on it |

### 2) Technical Debt

| Debt item | Why it exists | Where | Risk if ignored | Suggested fix |
|-----------|---------------|-------|-----------------|---------------|
| Unused modules from the Amplify app | The SSR routes that used them were removed | `lib/storage.ts`, `lib/gemini.ts`, `lib/server-secrets.ts`, `lib/auth-allowlist.ts`, `lib/security/*`, `instrumentation.ts`, `scripts/copy-pdf-worker.mjs`, `customHttp.yml` | Readers mistake dead code for the live path; tests cover code nobody runs | Remove, with their tests |
| `lib/` re-exports `packages/domain` | Left from the extraction of the domain package | `lib/aggregations.ts`, `lib/parsers/tpbank.ts` and others | Two import paths for the same code | Import from `@cashight/domain` and delete the wrappers |
| Several stacks in one repository | v1 retired but recreatable; two test environments | `terraform/`, `terraform/v2*`, five deploy workflows | Easy to change or apply the wrong stack | Remove v1 and the test stacks once they are no longer wanted |
| Other architecture docs describe v1 | Not updated for GKE | `docs/codebase/ARCHITECTURE.md`, `STACK.md`, `STRUCTURE.md`, `INTEGRATIONS.md`, `DIAGRAMS.md`, `docs/diagrams/`, `docs/DEPLOYMENT_SERVERLESS.md` | Misleads readers | Refresh or mark as historical |
| No coverage measurement | Never configured | `vitest.config.ts` | Untested code goes unnoticed | Add `@vitest/coverage-v8` |

### 3) Security Concerns

| Risk | OWASP category | Evidence | Current mitigation | Gap |
|------|----------------|----------|--------------------|-----|
| PAN / PII leakage | A02 | `packages/domain/src/parsers/`, `packages/domain/src/summary-payload.ts` | PAN masked and VIB descriptions scrubbed in the parsers; only aggregates can go to Gemini, and summaries are off in production | New log lines and payloads rely on review |
| Single-factor sign-in | A07 | `terraform/shared/identity.tf` (`mfa_configuration = "OFF"`) | One allowlisted email, enforced by the auth guard; PKCE; cost data needs a native Cognito session | MFA is off by the owner's choice, so a stolen Cognito password is enough to sign in |
| No Content-Security-Policy | A05 | `docs/v2-gke.md` §9 | HSTS, `nosniff`, `X-Frame-Options: DENY` | An injected script would not be blocked by policy |
| No WAF; rate limiting is per pod | A05 | `backend/server/rate-limit.ts`, `backend/server/http-server.ts` | 100 requests/s per pod, 1 MB body limit | The limit is shared by all callers and applied before authentication, so a flood can lock out the owner |
| Untrusted PDFs | A03 | `packages/domain/src/security/upload.ts`, parser workers | 5 MB limit, magic-byte check, checksum-pinned upload, parsing isolated in a Lambda | Relies on pdfjs handling hostile files |
| Accepted advisories | A06 | `auditConfig` in `pnpm-workspace.yaml` | Reached only through lint tooling | Revisit when upstream fixes ship |

### 4) Performance and Scaling Concerns

| Concern | Evidence | Current symptom | Scaling risk | Suggested improvement |
|---------|----------|-----------------|--------------|-----------------------|
| Every dashboard request loads the whole year | `backend/functions/dashboard-api/handler.ts` fetches all of the year's statements, five at a time, before filtering | None at one or two cards | Latency grows with the number of cards | Fetch only the requested period, or cache |
| The year query reads one page | `queryWorkspaceStatementsForYear` in `backend/shared/metadata.ts` ignores `LastEvaluatedKey` | None; a year is about 24 small records | Silent truncation past 1 MB of metadata | Paginate if usage grows |

### 5) Cost

The Google run rate was about $40.77 a month in the 2026-12-15 review (`docs/v2-gke.md` §10). Bills show ₫0 until the welcome credit runs out or expires on 2027-03-02, and no budget alert fires before then. A second cluster on the same billing account would add about $73 a month, because the free-tier credit covers only one.

### 6) Fragile/High-Churn Areas

Most-changed source files in the 90 days to 2026-12-25, excluding tests and lockfiles.

| Area | Why fragile | Safe change strategy |
|------|-------------|----------------------|
| `backend/server/start-api.ts`, `http-server.ts` | Startup, draining, auth and routing for every request | Run the container checks in CI; watch the release smoke tests |
| `.github/workflows/`, `scripts/v2-gke/` | A merge releases to production | Keep `scripts/platform/check-release-triggers.sh` passing |
| `terraform/shared/` | Holds the statements data and sign-in used by production | Plan first and use the workflow's `plan_check` guard |
| AWS SDK packages | Mixed versions break type checking (#216) | Upgrade every `@aws-sdk/*` package together; Dependabot groups them since #246 |

### 7) Open Questions

1. Should v1 and the test stacks be kept, now that GKE is production?
2. What is the rotation policy for the PDF password and the Google OAuth client secret?
3. Will AI summaries be turned back on in production? If not, the summary code and the Gemini parameter can go.
