# Cashight architecture views (v1)

> **Historical: this describes v1**, the serverless stack retired on 2026-12-19. For production, see [`docs/codebase/DIAGRAMS.md`](../codebase/DIAGRAMS.md).

Four views of v1, drawn from `terraform/`, `backend/functions/` and
`.github/workflows/`. They complement the full AWS diagram in
[`cashight-aws-architecture.png`](./cashight-aws-architecture.png). Mermaid renders them on GitHub;
edit the text blocks to update them.

1. [System overview](#1-system-overview)
2. [Statement upload pipeline](#2-statement-upload-pipeline)
3. [Read path: dashboard and AI summary](#3-read-path-dashboard-and-ai-summary)
4. [CI/CD pipelines](#4-cicd-pipelines)

## 1. System overview

A static SPA served from CloudFront, Cognito for sign-in, and a Regional REST API in front of
12 Lambda functions (Node 22, each released through a CodeDeploy canary on its `live` alias).
Everything runs in `ap-southeast-1`.

```mermaid
flowchart TB
  browser["Browser SPA<br/><small>Next.js static export, PWA</small>"]

  subgraph edge["Edge and identity"]
    cf["CloudFront + S3 frontend<br/><small>OAC, CSP headers</small>"]
    cognito["Cognito user pool<br/><small>PKCE, Google IdP</small>"]
    apigw["API Gateway (REST)<br/><small>Cognito authorizer, scopes</small>"]
  end

  subgraph lambda["Lambda — Node 22, canary on live alias"]
    workers["Workers<br/><small>parser-worker, invoice-parser-worker</small>"]
    guard["auth-guard<br/><small>pre sign-up / pre token trigger</small>"]
    apis["API handlers<br/><small>uploads, upload-status, statements,<br/>dashboard, summary, session-capabilities,<br/>cost-explorer, aws-invoices, aws-invoice-summary</small>"]
  end

  subgraph data["Data — ap-southeast-1"]
    uploads[("S3 uploads<br/><small>presigned PUT</small>")]
    sqs[["SQS parse queues<br/><small>+ DLQs, maxReceiveCount 3</small>"]]
    ddb[("DynamoDB<br/><small>jobs, statement index, authz</small>")]
    statements[("S3 statements<br/><small>parsed JSON</small>")]
  end

  ssm["SSM parameters<br/><small>Gemini key, PDF password</small>"]
  gemini["Gemini 2.5 Flash<br/><small>external</small>"]

  browser --> cf
  browser --> cognito
  browser --> apigw
  cognito --> guard
  apigw --> apis
  browser -. "presigned PUT" .-> uploads
  uploads -- "ObjectCreated" --> sqs
  sqs --> workers
  apis --> ddb
  apis --> statements
  apis --> uploads
  workers --> ddb
  workers --> statements
  workers --> ssm
  apis --> ssm
  apis --> gemini

  classDef compute fill:#EEEDFE,stroke:#534AB7,color:#3C3489
  classDef store fill:#E1F5EE,stroke:#0F6E56,color:#085041
  class workers,guard,apis compute
  class uploads,sqs,ddb,statements store
```

## 2. Statement upload pipeline

Nothing large passes through the API: the browser uploads straight to S3, and S3 → SQS drives the
worker. The browser polls the job record until it reaches a terminal state.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant U as uploads-api
  participant S3U as S3 uploads
  participant Q as SQS parse
  participant W as parser-worker
  participant D as DynamoDB
  participant S3S as S3 statements
  participant P as upload-status-api

  B->>B: SHA-256 of PDF (crypto.subtle)
  B->>U: POST /uploads {sha256}
  U->>D: job PENDING_UPLOAD
  U-->>B: jobId + presigned URL (checksum-pinned, 5 min)
  B->>S3U: PUT PDF
  S3U->>Q: ObjectCreated (uploads/statements/)
  Q->>W: message (batch size 1)
  W->>D: PENDING_UPLOAD → PROCESSING, idempotency record
  W->>S3U: GetObject
  W->>W: %PDF magic, SHA-256 match, try passwords,<br/>detect bank, parse, mask PAN → last4, Zod
  alt invalid / wrong password / unsupported bank / parse error
    W->>D: → FAILED (errorCode)
  else statement for that month already exists
    W->>D: → CONFLICT
  else ok
    W->>S3S: PutObject statements JSON
    W->>D: statement metadata
    W->>D: → SUCCEEDED
  end
  W->>S3U: delete PDF
  loop until terminal state
    B->>P: GET /uploads/{jobId}
    P->>D: read job
    P-->>B: state
  end
```

> **Known gap:** if the worker fails after `PROCESSING` (e.g. the S3 or DynamoDB write throws), the
> SQS retry finds the idempotency record already present and returns without error, so the job stays
> in `PROCESSING`. `invoice-parser-worker` avoids this with a `processingClaimId` that allows `resume`.

## 3. Read path: dashboard and AI summary

`dashboard-api` aggregates on the server. The browser then sends that `AggregatedView` to
`summary-api`, which strips it to anonymised aggregates before calling Gemini. API Gateway REST
integrations are buffered, so the summary arrives as one response.

```mermaid
flowchart TB
  browser["Browser<br/><small>period + bank in URL</small>"]
  apigw["API Gateway<br/><small>access token + scope check</small>"]

  subgraph dash["GET /dashboard"]
    dapi["dashboard-api"]
    ddb[("DynamoDB<br/><small>query by year</small>")]
    s3[("S3 statements<br/><small>GetObject ×N + Zod</small>")]
    agg["aggregate()<br/><small>pure, resolves bank</small>"]
  end

  subgraph sum["POST /summaries"]
    sapi["summary-api<br/><small>AggregatedViewSchema</small>"]
    strip["buildSummaryPayload()<br/><small>aggregates only, no PII</small>"]
    gemini["Gemini 2.5 Flash<br/><small>buffered response</small>"]
  end

  browser --> apigw
  apigw --> dapi
  dapi --> ddb
  dapi --> s3
  s3 --> agg
  agg -- "AggregatedView" --> browser
  browser -. "AggregatedView" .-> apigw
  apigw --> sapi
  sapi --> strip --> gemini
  gemini -- "summary text" --> browser

  classDef compute fill:#EEEDFE,stroke:#534AB7,color:#3C3489
  classDef store fill:#E1F5EE,stroke:#0F6E56,color:#085041
  class dapi,sapi compute
  class ddb,s3 store
```

## 4. CI/CD pipelines

Merging a PR into `main` deploys to production. Terraform is applied separately and manually.
All workflows authenticate to AWS through GitHub OIDC (no static keys).

```mermaid
flowchart LR
  pr(["Pull request"]) --> ci["ci.yaml<br/><small>audit, typecheck, lint, test,<br/>package artifacts</small>"]
  ci --> merge(["Merge to main"])

  subgraph app["application-deploy.yaml"]
    direction LR
    resolve["resolve"] --> backend["deploy-backend<br/><small>CodeDeploy canary<br/>on live alias</small>"]
    backend --> frontend["deploy-frontend<br/><small>build with prod Cognito,<br/>S3 + CloudFront</small>"]
    frontend --> smoke["smoke-tests"]
    smoke --> manifest["release-manifest<br/><small>checksums</small>"]
  end
  merge --> resolve

  tfpr(["PR touching terraform/**"]) --> tfci["tf-ci.yaml<br/><small>fmt, validate, lint</small>"]
  manual(["workflow_dispatch"]) --> infra["infrastructure-deploy.yaml<br/><small>terraform plan / apply</small>"]

  classDef job fill:#EEEDFE,stroke:#534AB7,color:#3C3489
  classDef tf fill:#E1F5EE,stroke:#0F6E56,color:#085041
  class resolve,backend,frontend,smoke,manifest job
  class tfci,infra tf
```
