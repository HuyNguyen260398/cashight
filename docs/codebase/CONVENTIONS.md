# Coding Conventions

Reviewed 2026-12-25. The project-wide rules are in [`CLAUDE.md`](../../CLAUDE.md); this page covers code style.

## Core Sections (Required)

### 1) Naming Rules

| Item | Rule | Example |
|------|------|---------|
| Files | kebab-case; Next.js reserved names as they are | `summary-payload.ts`, `page.tsx` |
| Functions | camelCase, verb first | `parseStatementPdf`, `buildSummaryPayload` |
| Handler factories | `create…Handler(deps)` | `createDashboardApiHandler` |
| Types and schemas | PascalCase; `XSchema` with inferred type `X` | `StatementSchema`, `Statement` |
| Constants, env vars and error codes | UPPER_SNAKE | `MAX_UPLOAD_BYTES`, `UNSUPPORTED_BANK` |

### 2) Formatting and Linting

- No formatter is configured. Match the file: two-space indent, single quotes, semicolons, trailing commas.
- ESLint 9 flat config with the Next.js core-web-vitals and TypeScript rules. TypeScript is strict.

### 3) Import and Module Conventions

- External packages first, then internal modules.
- `app/` and `frontend/` use the `@/` alias; `backend/` uses relative paths. Domain code is imported from `@cashight/domain/<module>`.
- Cloudscape components are imported by path, never from the package root.
- Named exports; no barrel files, apart from the parser entry points.

### 4) Error and Logging Conventions

- Handlers throw `ApiError(code, status, message)`; `errorResponse()` turns any error into a safe JSON body.
- Parsers throw typed errors, which workers map to a job `errorCode`.
- Log through the shared logger and `sanitizeForLog()`. Never log a card number, name, description, password or token.

### 5) Testing Conventions

- Tests go in the area's `__tests__/` folder as `<module>.test.ts(x)`.
- Prefer injected fakes to module mocks. See [`TESTING.md`](./TESTING.md).

### 6) Evidence

- `eslint.config.mjs`, `tsconfig.json`, `backend/shared/api-response.ts`, `backend/shared/observability.ts`
