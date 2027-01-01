# External Integrations

Reviewed 2026-12-25.

## Core Sections (Required)

### 1) Integration Inventory

| System | Purpose | Auth | If it fails |
|--------|---------|------|-------------|
| Amazon Cognito | Sign-in, with Google as a federated option | PKCE in the browser; the API verifies access tokens | Nobody can sign in. If signing keys cannot be fetched, the API reports an outage rather than signing the user out |
| Amazon S3 | Statements, uploads, cost exports, web app files | API role or worker role | Uploads and dashboards fail |
| Amazon DynamoDB | Metadata, jobs, authorization, cost caches | Same roles | API fails |
| Amazon SQS | Parse queues, each with a dead-letter queue | Lambda event source | Uploads wait; three failed deliveries move a message to the DLQ |
| AWS SSM Parameter Store | PDF password, Gemini key | Worker role | Protected PDFs cannot be opened |
| AWS Cost Explorer and Billing | AWS cost dashboard | API role | Only that dashboard fails |
| Google BigQuery | GCP billing export | GKE workload identity | Only that dashboard fails |
| Google Gemini | AI summaries | API key | Off in production |
| GitHub Actions | CI and releases | OIDC to both clouds, `main` only for releases; read-only in the cluster | No releases |
| Argo CD, reading the branch `deploy` on GitHub | Applies the API's manifests | None to read the public repository; in the cluster it writes only the API's kinds in `cashight` | The API keeps running; releases fail and go back |

### 2) Data Stores

| Store | Contents | Notes |
|-------|----------|-------|
| S3 `cashight-statements` | `users/{workspace}/statements/{last4}/{year}/{year}-{mm}.json`, invoices | Versioned; old versions kept 90 days |
| DynamoDB `cashight` | Statement and invoice metadata, jobs, authorization records, cost cache | Never holds transactions |
| S3 uploads bucket (`cashight-gcp-uploads-…`) | PDFs awaiting parsing | Deleted after parsing |
| BigQuery `cashight_billing_export` | Google billing export | Data starts 2026-12-04 |

The first two were created for v1 and are shared, so retiring v1 did not move any data ([`docs/gke.md`](../gke.md) §13).

### 3) Secrets and Credentials Handling

- No long-lived cloud keys: the API and CI use federated identities, and Lambdas use roles.
- Secrets are in SSM Parameter Store. `terraform.tfvars` and `.env.local` are gitignored.
- No rotation schedule is documented.

### 4) Reliability and Failure Behavior

- **Queues:** 360 s visibility timeout, three attempts. Bad PDFs end the job as `FAILED`; only infrastructure errors are retried.
- **API:** 29 s request timeout. On shutdown a pod stops reporting ready but serves for another 45 s, while the load balancer drains it.
- **Cost queries:** cached, with a five-minute refresh cooldown.
- **Releases:** failed smoke tests roll the API (a revert commit on `deploy`), workers and auth guard back. A lost cluster: [`gke-cluster-lost.md`](../runbooks/gke-cluster-lost.md).

### 5) Observability for Integrations

- **API:** structured JSON logs in Cloud Logging. **Workers:** CloudWatch Logs.
- `sanitizeForLog()` in `backend/shared/observability.ts` drops sensitive fields.
- An uptime check on the API emails the owner when it is down.
- Four Grafana Cloud dashboards and Google alerts watch the cluster; a fifth dashboard and CloudWatch alarms watch AWS ([`docs/gke.md` §16](../gke.md#16-monitoring)). No tracing in production.

### 6) Evidence

- `backend/shared/clients.ts`, `backend/server/jwt.ts`, `backend/server/gcp-cost-explorer-api/adapter.ts`
- `terraform/shared/`, `terraform/gke/`, `terraform/cluster/`, `terraform/data/`, `terraform/workers/`
