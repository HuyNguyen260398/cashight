# Testing Patterns

Reviewed 2026-12-25.

## Core Sections (Required)

### 1) Test Stack and Commands

```bash
pnpm test                                       # all unit tests, one pass
pnpm test lib/__tests__/aggregations.test.ts    # one file
pnpm test --shard=1/2                           # half of the suite
pnpm test:e2e                                   # Playwright; starts its own servers
pnpm tsx scripts/test-parser.ts                 # parsers against the private PDFs
```

Vitest runs in Node by default. Component tests opt in to a DOM with `// @vitest-environment jsdom`.

### 2) Test Layout

| Location | Covers |
|----------|--------|
| `app/__tests__/` | Components and pages |
| `backend/__tests__/` | Handlers, adapters, container server, workers |
| `frontend/__tests__/` | Auth, API client, hooks, URL state |
| `lib/__tests__/` | Domain logic and parsers |
| `scripts/__tests__/`, `scripts/local/__tests__/` | Release scripts, manifests, local stack |
| `tests/e2e/` | Browser flows on desktop and two phone profiles |
| `terraform/*/tests/` | Terraform tests, run by `tf-ci.yaml` |

### 3) Test Scope Matrix

| Scope | Covered | Notes |
|-------|---------|-------|
| Unit | Yes | About 1,620 tests |
| Component | Yes | Testing Library |
| Browser | Yes | Runs against the local stack with fake cloud services |
| Container | Yes | CI builds the image, parses a PDF in it and probes the API |
| Production | Smoke only | The release checks the API with a real token, then the web app |
| Real statements | Local only | Skipped in CI because the PDFs are private |

### 4) Mocking and Isolation Strategy

- Handlers take their dependencies as arguments, so tests pass fakes instead of patching SDKs.
- Playwright pins the auth bypass and both fake cost adapters, so a run never reaches a billable service. It uses its own data directory.
- Fixture-dependent suites use `skipIf` when `test-pdfs/` is empty. Run them locally before merging a parser change.

### 5) Coverage and Quality Signals

- No coverage tool is configured.
- Pull requests must pass three checks: build and unit tests, container image, and Playwright.
- Not covered by automated tests: signed-in pages in production, and live AWS uploads.

### 6) Evidence

- `vitest.config.ts`, `playwright.config.ts`, `.github/workflows/ci.yaml`, `scripts/smoke-serverless.mjs`
