# Cashight v2 on GKE Autopilot — design

Date: 2026-12-01 · Branch base: `cashight-gke` (cut from `cashight-v2` at `81999f2`) · Status: draft, awaiting approval

Supersedes, once accepted and live: the compute half of
`2026-11-08-cashight-v2-minimal-design.md` (EKS on Fargate). Everything in that
spec that is not about where the API pod runs still applies and is referenced
below by section number ("minimal §x").

## 1. Intent

v2 minimal works and has passed its acceptance (`docs/v2-minimal.md` §12), but
it costs **≈ $187–193/month**, and almost all of that is fixed overhead around
one 0.25 vCPU pod: the EKS control plane ($73), the NAT gateway (≈ $48), the
ALB (≈ $29–32) and two system pods on Fargate (CoreDNS and the Load Balancer
Controller, ≈ $22).

A cost comparison of AWS, Google and Azure for exactly this workload
(2026-12-01) put the same minimal setup at **≈ $30/month on GKE Autopilot**:

- GKE's free tier credits $74.40/month per billing account, which covers the
  cluster management fee of **one** Autopilot or zonal cluster.
- Autopilot bills Pod requests only; system pods (DNS, the Gateway controller,
  logging agents) are not billed.
- Autopilot nodes can egress directly, so there is no NAT gateway.
- The global external Application Load Balancer costs one forwarding-rule
  block ($0.025/h ≈ $18.25/month).

**Decided with the user (2026-12-01):** move the v2 minimal setup to **GKE
Autopilot in `asia-southeast1` (Singapore)**. Only the API pod's compute and
its ingress move. The data plane stays on AWS.

### 1.1 Branching

All GKE work lives on the long-lived branch **`cashight-gke`**, cut from
`cashight-v2` at `81999f2` (v2 minimal's go-live record).

- Feature branches for this migration are created from `cashight-gke`, and
  their pull requests target `cashight-gke`, never `cashight-v2` or `main`.
- `cashight-v2` keeps deploying v2 minimal (`v2-minimal-release.yaml` triggers
  only on pushes to `cashight-v2`), so the running EKS stack is unaffected by
  anything merged into `cashight-gke`.
- `v2-gke-release.yaml` triggers only on pushes to `cashight-gke` (§6), and
  both CI identities trust only `refs/heads/cashight-gke` (§4.2, §10).
- Fixes to v2 on `cashight-v2` are merged forward
  (`git switch cashight-gke && git merge cashight-v2`) so the two do not
  drift. Never merge `cashight-gke` into `cashight-v2` before decommission
  (§7, phase E). Whether `cashight-gke` then merges back into `cashight-v2` or
  replaces it is an open question (§12).
- Terraform roots are applied from a workstation checkout of `cashight-gke`.
  The `terraform/v2-minimal` edits made there (shared IAM module, `removed`
  blocks) must keep its plan at **no changes** apart from the intended state
  moves, so applying v2 minimal from either branch is safe.

## 2. Goals, non-goals, anti-goals

**Goals**

- `api.cashight-v2.nghuy.link` is served by one `cashight-api` pod on a GKE
  Autopilot cluster, with the same behaviour as v2 minimal: every route except
  the AI summaries, which answer 404 (minimal §5.4).
- Steady-state cost of **≤ $40/month** for everything that changes (GKE, load
  balancer, Artifact Registry, Cloud Logging), verified from billing after a
  week. The AWS-side items that stay (Lambdas, SQS, DynamoDB, S3, CloudFront,
  Route 53) remain at ≈ $2–5.
- The cutover from EKS to GKE has **no user-visible downtime** and can be rolled
  back by repointing DNS for as long as the EKS cluster still exists.
- The same release gate as minimal: deploy by digest, wait for rollout, prove
  the new revision on `/health`, run the smoke suite, roll back automatically on
  failure (minimal §6.1).
- Keyless CI on both clouds: GitHub OIDC into AWS (a new role,
  `cashight-gke-github-ci`, §4.2) and into Google Cloud (Workload Identity
  Federation). No long-lived keys anywhere.
- Every piece is reproducible from Terraform and repo manifests.

**Non-goals**

- Moving any data. DynamoDB `cashight-v2`, the three S3 buckets, both SQS
  queues and their DLQs, Cognito, the CloudFront SPA, Route 53 and both ACM
  certificates stay on AWS, untouched.
- Moving the parse workers. They stay SQS-triggered Lambdas (minimal §4.4).
- Changing v1 or the ephemeral full v2 platform (`terraform/platform`).
- High availability, canary releases, GitOps, in-cluster telemetry (same as
  minimal §2).

**Anti-goals** (it fails if any of these happen, even when the app runs)

- A second GKE cluster on the same billing account, or a cluster that loses
  the free-tier credit, without the cost table and the budget being updated.
- A GKE cluster enrolled in the **Extended** release channel (extra management
  fee for extended support).
- Any long-lived credential: no AWS access keys in the cluster, no Google
  service account key files in GitHub.
- A deploy that can report success while the API is broken.
- Any PCI or AI-payload convention in `CLAUDE.md` weakened.
- Two stacks serving or both owning `api.cashight-v2.nghuy.link` at once
  outside the cutover window.

## 3. Constraints

- **Google Cloud:** region `asia-southeast1`. Autopilot clusters are always
  regional. The free-tier credit is per **billing account** and covers one
  zonal or Autopilot cluster; a second cluster costs ≈ $73/month.
- **AWS:** region `ap-southeast-1` everywhere, as today. The API pod calls DynamoDB,
  S3, Cost Explorer and the Billing APIs in AWS over the internet (≈ 1–2 ms
  Singapore↔Singapore).
- **Cross-cloud identity:** the pod gets AWS credentials through
  `sts:AssumeRoleWithWebIdentity`, using a **projected Kubernetes service
  account token** issued by the GKE cluster. The GKE cluster's OIDC issuer is
  `https://container.googleapis.com/v1/projects/<project>/locations/asia-southeast1/clusters/<cluster>`,
  which AWS IAM can trust as an OIDC provider. This is the same mechanism IRSA uses on
  EKS, so **the application code does not change**: the AWS SDK's default
  credential chain reads `AWS_ROLE_ARN` and `AWS_WEB_IDENTITY_TOKEN_FILE`.
  *This must be proven end to end before anything else is built (plan Task 4).*
- **Image architecture:** amd64, the image v2 minimal already builds
  (`<sha>-amd64`). Autopilot's default general-purpose compute is amd64; Arm on
  Autopilot needs a different compute class and is not cheaper at this size.
- **Autopilot resource rules:** general-purpose Pods need a CPU:memory ratio
  between 1:1 and 1:6.5. The current request (250m CPU / 256Mi) is just inside
  1:1.
- **TLS before cutover:** the API certificate must be issued **before** DNS
  moves, so it uses Certificate Manager with **DNS authorization** (a CNAME in
  Route 53), not a load-balancer-authorized certificate.
- **Terraform state** stays in `cashight-tfstate` (S3 + KMS
  `alias/cashight-tfstate`), applied from the workstation like every other root.
  The Google provider authenticates with Application Default Credentials on the
  workstation (`gcloud auth application-default login`).
- **Values not yet known** (the user's `gcloud` output is pending): Google Cloud
  project ID, billing account ID, and whether the billing account already has
  another GKE cluster using the free credit. Every place that needs them takes a
  variable; plan Task 0 resolves them.

## 4. Architecture

```
Browser ── CloudFront (cashight-v2.nghuy.link, terraform/v2, unchanged)
   │
   └── api.cashight-v2.nghuy.link  (Route 53 A record → global static IP)
            │
            ▼
   Google global external Application Load Balancer
   (GKE Gateway, class gke-l7-global-external-managed,
    Certificate Manager cert, HTTP→HTTPS redirect)
            │  container-native LB (NEG), health check /readyz
            ▼
   GKE Autopilot cluster cashight-v2-gke (asia-southeast1)
     └─ cashight-api ×1  (merged API, all routes, amd64)
            │  projected SA token ─► AWS STS AssumeRoleWithWebIdentity
            │                         role cashight-v2-gke-api
            ▼
   AWS ap-southeast-1 (unchanged): DynamoDB cashight-v2, S3 ×3,
   Cost Explorer / Billing, Cognito JWKS

uploads bucket ─(S3→SQS)─► cashight-v2-parse ─► Lambda parser-worker        (unchanged)
                          cashight-v2-invoice-parse ─► Lambda invoice-parser-worker
```

### 4.1 What moves, what stays

| Piece | v2 minimal (today) | v2 on GKE |
|---|---|---|
| API compute | EKS Fargate pod | GKE Autopilot pod |
| Control plane | EKS `cashight-v2-min`, $73 | GKE Autopilot `cashight-v2-gke`, covered by free tier |
| Ingress | ALB + AWS Load Balancer Controller pod | GKE Gateway → global external ALB (no in-cluster controller pod) |
| API certificate | ACM (`terraform/v2`) | Certificate Manager, DNS-authorized in Route 53 |
| Egress | NAT gateway + S3/DynamoDB gateway endpoints | Direct from Autopilot nodes (public node IPs) |
| AWS credentials | IRSA (EKS OIDC provider) | Projected KSA token + AWS IAM OIDC provider for the GKE issuer |
| Image registry | ECR `cashight-backend` | Artifact Registry `asia-southeast1-docker.pkg.dev/<project>/cashight` |
| App logs | Fargate Fluent Bit → CloudWatch, 7 days | Cloud Logging (default `_Default` bucket) |
| Parse workers | Lambdas in `terraform/v2-minimal` | Same Lambdas, moved to `terraform/v2-workers` (§4.5) |
| Data, Cognito, SPA, Route 53 zone | `terraform/v2` | unchanged |
| CI deploy | `v2-minimal-release.yaml`, AWS OIDC | `v2-gke-release.yaml`, AWS OIDC + Google WIF |

### 4.2 New Terraform root: `terraform/v2-gke/`

Persistent lifecycle (always-on). State key `cashight/v2-gke/terraform.tfstate`.
It has **both** the `google` and `aws` providers and reads `terraform/v2`
outputs through `terraform_remote_state`, as `terraform/v2-minimal/main.tf`
does.

Google side:

- **Project services:** `container`, `compute`, `artifactregistry`,
  `certificatemanager`, `iam`, `iamcredentials`, `sts`, `logging`,
  `billingbudgets`. Enabled with `disable_on_destroy = false`.
- **Network:** a dedicated VPC `cashight-v2-gke` with one subnet in
  `asia-southeast1` and secondary ranges for Pods and Services (VPC-native,
  required by Gateway). No Cloud Router, no Cloud NAT.
- **GKE Autopilot cluster `cashight-v2-gke`:**
  - `enable_autopilot = true`, location `asia-southeast1`.
  - **Release channel `REGULAR`.** A Terraform test fails for `EXTENDED`.
  - Workload Identity is on (Autopilot default). It is not needed by the app
    (the app talks to AWS, not Google APIs), only by Google's own agents.
  - **Control-plane access** (my call, mirrors minimal §6.2 but tighter): the
    **DNS-based control-plane endpoint** is enabled with external traffic
    allowed, and the IP-based endpoint keeps no authorized networks except the
    ones the user adds. Access is gated by IAM. GitHub runners have no fixed
    IP; DNS-endpoint access needs IAM permission `container.clusters.connect`
    and avoids a `0.0.0.0/0` authorized network. *Builder's call to fall back to
    the public IP endpoint with IAM only, and to say so in the doc, if the DNS
    endpoint causes problems with `get-gke-credentials`.*
  - Gateway API: Autopilot enables it by default. The root also sets
    `gateway_api_config { channel = "CHANNEL_STANDARD" }` explicitly so
    a provider default change cannot silently drop it.
  - `deletion_protection = true`. `scripts/v2-gke/teardown.sh` flips it.
  - Labels: `environment = v2-gke`, `project = cashight`,
    `managed-by = terraform` (Google label syntax; used for billing breakdown).
- **Artifact Registry** Docker repository `cashight` in `asia-southeast1`, with a
  cleanup policy that keeps the 10 most recent versions and deletes untagged
  images older than 14 days.
- **Global static IPv4** `cashight-v2-gke-api`, referenced by the Gateway.
- **Certificate Manager:** a DNS authorization for
  `api.cashight-v2.nghuy.link`, a Google-managed certificate using it, a
  certificate map `cashight-v2-gke` with one entry for the hostname.
- **GitHub Workload Identity Federation:** a workload identity pool `github`
  with an OIDC provider for `https://token.actions.githubusercontent.com`, and
  an attribute condition that accepts **only**
  `assertion.repository == 'HuyNguyen260398/cashight' && assertion.ref == 'refs/heads/cashight-gke'`
  (same shape as the AWS CI role trust below). A service account `cashight-v2-gke-ci`
  impersonable only from that principal set, with:
  - `roles/artifactregistry.writer` on the `cashight` repository only;
  - `roles/container.clusterViewer` on the project (enough for
    `get-credentials`). In-cluster rights come from Kubernetes RBAC below, so
    the CI identity is namespace-scoped like the EKS access entry.
- **Budget:** a `google_billing_budget` for the project at **$40/month** with
  alerts at 50/90/100 % of actual spend. *Optional and off by default
  (`enable_budget`)*, because creating budgets needs a billing-account-level
  role the user may not want Terraform to hold.

AWS side (same root):

- **IAM OIDC provider** for the GKE cluster's issuer URL, client ID
  `sts.amazonaws.com`.
- **IAM role `cashight-v2-gke-api`**, trusted by that provider only for
  `sub = system:serviceaccount:cashight:cashight-api` and
  `aud = sts.amazonaws.com`. Its permissions are **exactly** today's
  `cashight-v2-min-api` statements (union of `api` and `aws-api`, minus
  `GetGeminiKey`). To avoid a third hand-copied list, the statements move into
  a small shared module `terraform/modules/cashight_api_access` (outputs the
  policy JSON) that both `terraform/v2-minimal` and `terraform/v2-gke` use.
  `terraform/v2-minimal`'s plan must show **no changes** after the refactor.
- **Route 53 records** in `nghuy.link.`:
  - the DNS-authorization CNAME for Certificate Manager (from the first apply);
  - `api.cashight-v2.nghuy.link` A → the static IP, **only when
    `api_dns_live = true`** (cutover, §7). Until then the record belongs to
    `terraform/v2-minimal`.

- **IAM role `cashight-gke-github-ci`** for the GKE release workflow, trusted
  through the account's existing GitHub OIDC provider (the one
  `terraform/v2/ci.tf` references) for exactly
  `repo:HuyNguyen260398/cashight:ref:refs/heads/cashight-gke`. Its
  permissions are the subset of `cashight-v2-github-ci` that the workflow
  uses: `SpaDeploy`, `SpaInvalidate`, `ReadSmokeClientSecret` and the worker
  Lambda update/publish/alias statements. No ECR or EKS permissions (images go
  to Artifact Registry). The existing `cashight-v2-github-ci` role is left
  unchanged.

Kubernetes bootstrap (same root, `kubernetes` provider against the new
cluster), for the same reason as minimal §4.3 (CI's namespace-scoped rights
cannot create cluster-scoped objects):

- Namespace `cashight`.
- `LimitRange cashight-defaults` with default requests `250m` / `256Mi`.
  Autopilot bills requests, so a container without them must not get
  Autopilot's larger defaults by accident.
- `RoleBinding cashight-ci-edit`: ClusterRole `edit` in `cashight` for the user
  `cashight-v2-gke-ci@<project>.iam.gserviceaccount.com`.

**Mutual exclusion** (as in minimal §4.1): the full ephemeral EKS platform and
GKE must not both run, because both would claim the API hostname. The
`terraform/v2-gke` apply refuses while the EKS cluster `cashight-v2` (full
platform) exists. `scripts/platform/bring-up.sh` refuses while
`terraform/v2-gke` owns the DNS record (it reads that root's
`api_dns_live` output). EKS v2 minimal is allowed to coexist with GKE **until
decommission** (§7); that's the cutover window.

### 4.3 Kubernetes manifests: `deploy/cashight/overlays/v2-gke/`

A copy of `overlays/v2-minimal`, then changed. It does **not** use
`deploy/cashight/base` (same reasoning as minimal §4.3).

- `serviceaccount.yaml`: `cashight-api` **without** the
  `eks.amazonaws.com/role-arn` annotation. `automountServiceAccountToken: false`
  on the ServiceAccount; the pod mounts only the projected AWS token below.
- `deployment.yaml`: identical to minimal's (1 replica, `maxSurge 1 /
  maxUnavailable 0`, Downward-API `POD_TEMPLATE_HASH`, probes, security
  context, read-only root FS, `/tmp` emptyDir, requests and limits
  `250m` / `256Mi`), plus:
  - a **projected volume** `aws-iam-token` with a
    `serviceAccountToken` source, `audience: sts.amazonaws.com`,
    `expirationSeconds: 3600`, mounted read-only at
    `/var/run/secrets/aws-iam-token/serviceaccount`;
  - env `AWS_ROLE_ARN` (the role from §4.2),
    `AWS_WEB_IDENTITY_TOKEN_FILE=/var/run/secrets/aws-iam-token/serviceaccount/token`,
    `AWS_REGION=ap-southeast-1`, `AWS_STS_REGIONAL_ENDPOINTS=regional`;
  - `nodeSelector: kubernetes.io/arch: amd64` (explicit; Autopilot default).
- `env.yaml`: same keys and values as minimal's, including
  `AI_SUMMARY_ENABLED: "false"` and
  `ALLOWED_ORIGIN: https://cashight-v2.nghuy.link`.
- `service.yaml`: same Service. Container-native load balancing via NEG
  (`cloud.google.com/neg: '{"ingress": true}'` is implied for Gateway on
  VPC-native clusters; set it explicitly).
- **Gateway API instead of Ingress:**
  - `gateway.yaml`: `Gateway cashight`, class
    `gke-l7-global-external-managed`, listeners HTTP:80 and HTTPS:443,
    `spec.addresses` → `NamedAddress cashight-v2-gke-api`, annotation
    `networking.gke.io/certmap: cashight-v2-gke`.
  - `httproute.yaml`: `HTTPRoute cashight-api` on the HTTPS listener,
    host `api.cashight-v2.nghuy.link`, `/` → `cashight-api:8080`;
    and `HTTPRoute https-redirect` on the HTTP listener with a
    `RequestRedirect` to HTTPS (301).
  - `healthcheckpolicy.yaml`: `HealthCheckPolicy` for `cashight-api`,
    HTTP on the serving port, path `/readyz`.
  - The GKE Gateway controller runs in Google's control plane; there is **no**
    load-balancer controller pod, IRSA role or Helm release.
- `kustomization.yaml`: image `cashight-backend` →
  `asia-southeast1-docker.pkg.dev/<project>/cashight/cashight-backend`
  by digest. `scripts/platform/pin-image.sh` already rewrites name and digest.

The Namespace, LimitRange and CI RoleBinding are owned by Terraform (§4.2).

### 4.4 Logging

Container stdout goes to Cloud Logging automatically. The `_Default` bucket's
30-day retention and the first 50 GiB/project/month of ingestion are free, and
cashight logs a few MB a day. No Fluent Bit config, no log group. The PCI
logging rules are unchanged: the app's logger already never writes PANs,
descriptions or tokens.

### 4.5 Workers: ownership moves, functions don't

The two worker Lambdas, their roles, log groups and SQS event source mappings
live in `terraform/v2-minimal/workers.tf` today, so destroying that root would
delete them. Before decommission they move, **without being recreated**, into a
new small root **`terraform/v2-workers/`** (state key
`cashight/v2-workers/terraform.tfstate`):

- `terraform/v2-workers` declares the same resources and adopts them with
  `import` blocks.
- `terraform/v2-minimal` drops them with `removed { lifecycle { destroy = false } }`
  blocks.
- Acceptance: after both applies, `terraform plan` in each root shows **no
  changes**, the function ARNs and `live` aliases are unchanged, and
  `scripts/v2-minimal/deploy-workers.sh` still works (it addresses functions
  by name).

`deploy-workers.sh` moves to `scripts/v2-workers/deploy-workers.sh` (the old
path stays as a one-line wrapper until v2 minimal's workflow is deleted).

### 4.6 Region and latency

Google `asia-southeast1` and AWS `ap-southeast-1` are both Singapore. Every
API request makes one or more AWS calls (DynamoDB, S3 presign is local,
Cost Explorer is remote anyway). Expect +1–3 ms per AWS call compared with
in-VPC calls on EKS. The dashboard makes a handful of DynamoDB queries per
load, so the added latency is under ~20 ms. Acceptable for a single-user app.

## 5. Application changes

**None to application code.** Specifically:

- AWS clients already use the SDK's default credential chain with an explicit
  region (`backend/shared/clients.ts`, `backendRegion()` →
  `STORAGE_REGION`), and the chain reads the web-identity variables (§4.3).
- `/health`'s revision check, the merged `api-all` entrypoint and
  `AI_SUMMARY_ENABLED=false` work unchanged (minimal §5.1–5.4).
- CORS already allows exactly one origin from `ALLOWED_ORIGIN`.

If plan Task 4 shows the SDK needs a change (e.g. an STS region quirk), it is
made in `backend/shared/` behind configuration, with tests, so v1, the full v2
and v2 minimal behave exactly as before.

## 6. Deploying: workflow `v2-gke-release.yaml`

A copy of `v2-minimal-release.yaml`, then changed. The `V2_TARGET` repository
variable already selects the active v2 workflow; it gains the value `gke`.
`v2-minimal-release.yaml` runs only when `V2_TARGET == 'minimal'`, the new one
only when `V2_TARGET == 'gke'`. Jobs do **not** set `environment:` (minimal §6.1).

1. **Image:** authenticate to Google with
   `google-github-actions/auth` (WIF, service account `cashight-v2-gke-ci`),
   `gcloud auth configure-docker asia-southeast1-docker.pkg.dev`, build amd64,
   push `<sha>-amd64`, resolve the digest.
2. **Workers:** AWS OIDC with the new GKE CI role (`vars.GKE_AWS_CI_ROLE_ARN`, §4.2),
   `pnpm build:lambdas`, `scripts/v2-workers/deploy-workers.sh` (unchanged
   logic: publish version, move `live`, record previous for rollback).
3. **Cluster:** `google-github-actions/get-gke-credentials` with
   `use_dns_based_endpoint: true`, cluster `cashight-v2-gke`, location
   `asia-southeast1`.
4. `record-revision.sh`, `pin-image.sh`, `version-release.sh`,
   `kubectl apply -k deploy/cashight/overlays/v2-gke`,
   `kubectl rollout status … --timeout=5m`. These scripts only use `kubectl`
   and need no change.
5. **Endpoint:** `scripts/v2-gke/api-endpoint.sh` reads the Gateway's
   address (`kubectl get gateway cashight -o jsonpath='{.status.addresses[0].value}'`)
   and prints `api.cashight-v2.nghuy.link:443:<ip>` as `connect_to` when the
   hostname does not resolve to that IP yet (before cutover), else nothing.
   `wait-revision.sh` and `smoke-serverless.mjs` already accept a
   connect-to override (`SMOKE_API_CONNECT_TO`).
6. Smoke with `SMOKE_EXPECT_AI_SUMMARY_DISABLED=true`, as minimal.
7. On failure: `rollback.sh` (kubectl undo + Lambda aliases back), fail the job.
8. **SPA:** unchanged job, gated on `V2_TARGET == 'gke'`. The SPA's API URL is
   the same hostname.

The deployed digest and the cluster go into the job summary.

## 7. Migration and cutover

The order makes every step reversible until the last one.

| Phase | What happens | User impact | Rollback |
|---|---|---|---|
| **A. Build beside** | `terraform/v2-gke` applied with `api_dns_live = false`. Certificate issued through DNS authorization. First release with `V2_TARGET=minimal` still set, run by `workflow_dispatch` of `v2-gke-release.yaml` with an input that skips the SPA job. Verified through `--connect-to` the static IP. | None. DNS still points at the ALB. | `terraform destroy` on `v2-gke`. |
| **B. Workers move** | `terraform/v2-workers` adopts the Lambdas; `terraform/v2-minimal` forgets them (§4.5). | None. Same functions. | Reverse the `import`/`removed` pair. |
| **C. Cutover** | 1) `terraform/v2-minimal` forgets `aws_route53_record.api` (`removed`, `destroy = false`). 2) `terraform/v2-gke` applies with `api_dns_live = true`, which imports and repoints the A record at the static IP (TTL 60) and deletes the AAAA alias (no IPv6 on the GKE side). 3) Set `V2_TARGET=gke`. | Clients follow DNS within ~60 s; both stacks serve identical responses meanwhile (same data, same origin). | Point the record back at the ALB (`api_dns_live = false` + re-adopt in `v2-minimal`), set `V2_TARGET=minimal`. |
| **D. Soak** | 7 days. Watch uptime check, Cloud Logging errors, DLQs, billing. | None. | As C. |
| **E. Decommission** | `scripts/v2-minimal/teardown.sh` destroys the EKS cluster, NAT, ALB and VPC (workers and DNS are no longer in that state). `v2-minimal-release.yaml` is deleted. ECR keeps its images (`terraform/v2` owns it; the full platform still uses it). `docs/v2-minimal.md` is marked superseded. | None. | Re-apply `terraform/v2-minimal` (≈ 20 min) and repoint DNS. |

`terraform/grafana`'s uptime check on `api.cashight-v2…/health` keeps working
through the cutover because it checks the hostname, not the backend.

## 8. Cost target and verification

Estimate, USD/month, 730 h, Singapore. Google list prices; Autopilot
Singapore rates to be confirmed from the Cloud Billing Catalog API before apply.

| Item | ≈ $/mo |
|---|---:|
| GKE cluster management fee ($0.10/h), offset by the free-tier credit ($74.40) | 0 |
| Autopilot `cashight-api` 0.25 vCPU / 0.25 GiB (US list $0.0445/vCPU-h, $0.0049225/GiB-h; Singapore ≈ +10–25 %) | 9–11 |
| Global external ALB: forwarding rules ($0.025/h for the first 5) + data processed ($0.008/GB) | 18.3–19 |
| Static external IP in use by the forwarding rule | 0–3.7 (verify) |
| Certificate Manager (first 100 certificates free) | 0 |
| Artifact Registry (0.5 GB free, then $0.10/GB) | 0–0.5 |
| Cloud Logging (50 GiB/project/month free) | 0 |
| Internet egress (API responses, a few GB) | < 1 |
| **Google subtotal** | **≈ 28–35** |
| AWS items that stay: Lambdas, SQS, DynamoDB, S3, CloudFront, Route 53, ECR | 2–5 |
| **Total** | **≈ 30–40** |

Compared with v2 minimal's ≈ $187–193/month: about **$150/month saved**, once
the EKS cluster is gone (phase E). During phases A–D both run (≈ $220–230/month
pro rata), so the soak should not run longer than needed.

Verification (acceptance criteria):

- Before apply: recompute the Google lines from the Cloud Billing Catalog API
  (`gcloud billing` or the `cloudbilling.googleapis.com` SKU list) for
  `asia-southeast1`, and record the result in `docs/v2-gke.md`.
- Confirm in Billing → Reports that the GKE free-tier credit is applied to
  `cashight-v2-gke` (and that no other cluster on the billing account consumes
  it).
- About 7 days after cutover: record the actual Google run rate (Billing
  Reports grouped by SKU, label `environment = v2-gke`) and AWS Cost Explorer
  showing the EKS, NAT, ALB, Fargate and public IPv4 lines at zero after
  phase E.
- The optional Google budget (§4.2) at $40/month.

## 9. Acceptance criteria

1. `terraform/v2-gke` applies cleanly from an empty state. Its plan contains
   exactly one `google_container_cluster` with `enable_autopilot = true` and
   release channel `REGULAR`, no `google_container_node_pool`, no
   `google_compute_router_nat`, and no `google_service_account_key`.
   `terraform test` covers these and the WIF attribute condition.
2. A debug pod using the `cashight-api` ServiceAccount and projected token runs
   `aws sts get-caller-identity` and gets `assumed-role/cashight-v2-gke-api/…`.
   The same pod with a different ServiceAccount is denied.
3. `kubectl get pods -n cashight` shows exactly one `cashight-api` pod. The
   Gateway is `Programmed`, the certificate is `ACTIVE`, and
   `curl --connect-to` against the static IP returns `/health` → ok over a
   valid certificate before cutover.
4. `v2-gke-release.yaml` deploys a new digest end to end. A deliberately broken
   build (failing `/readyz`) is rolled back automatically and the job fails.
5. The smoke suite passes against both v2 hostnames after cutover. Uploading
   the TPBank and VIB sample PDFs produces statements matching the expected
   values in `CLAUDE.md` (parsed by the unchanged Lambda workers). The summary
   routes answer 404 and the SPA shows no AI summary UI.
6. Phase B leaves `terraform plan` at no changes in `v2-minimal` and
   `v2-workers`, with the worker ARNs and `live` aliases unchanged.
7. Cutover causes no failed uptime checks in `terraform/grafana`.
8. After phase E, `aws eks list-clusters` has no `cashight-v2-min`, and no NAT
   gateway, ALB or v2-minimal VPC remains.
9. `docs/v2-gke.md` covers prerequisites, apply, deploy, rollback, cutover,
   teardown, the security notes (cross-cloud trust, control-plane access) and
   the cost table with verified prices. `docs/v2-minimal.md`,
   `docs/v2-resources.md` and `CLAUDE.md`'s command table link to it.
10. `pnpm test`, `pnpm tsc --noEmit`, `pnpm lint`, `terraform fmt/validate/test`,
    kubeconform for the new overlay (with Gateway API CRD schemas) and the
    existing platform checks pass.
11. No change to v1 resources, and no change to `terraform/platform`'s planned
    behaviour.

## 10. Security notes

- **Cross-cloud trust is narrow.** The AWS role trusts one OIDC issuer (one GKE
  cluster) and one subject (`system:serviceaccount:cashight:cashight-api`) with
  one audience. Anyone who can create pods with that ServiceAccount in that
  namespace can use the role, which is the same exposure as IRSA on EKS. CI's
  `edit` rights in `cashight` include that, as they do on EKS today.
- **GitHub → Google and GitHub → AWS** are both limited to the `cashight-gke`
  branch of this repository: the WIF attribute condition and the AWS role's
  `repo:HuyNguyen260398/cashight:ref:refs/heads/cashight-gke` subject. The
  existing v2 CI role (trusting `cashight-v2` only) is not widened.
- **Public node IPs:** Autopilot nodes get external IPs so they can reach AWS
  without Cloud NAT. Google's default firewall for Autopilot only admits the
  load balancer's health checks and proxies to Pod ports; nodes expose no
  SSH. Private nodes + Cloud NAT cost ≈ $5–8/month more; that is the fallback if
  this is rejected.
- PCI and AI-payload rules in `CLAUDE.md` are unchanged. Summaries stay off.

## 11. Left to the builder

- DNS-based vs IP-based control-plane endpoint for CI (§4.2).
- Exact module boundaries inside `terraform/v2-gke` (one root with files per
  concern is fine; no module is required except
  `cashight_api_access`).
- Whether the Google budget is created by Terraform or by hand.
- Whether `v2-workers` adoption happens in phase B or is folded into phase C.
- Final pod requests after measuring on Autopilot (stay within the 1:1–1:6.5
  ratio).

## 12. Open questions for the user

1. **Google Cloud project and billing:** project ID to use (new project
   `cashight-v2` recommended), billing account ID, and whether any other GKE
   cluster exists on that billing account (it would take the free-tier credit).
2. **Budget:** should Terraform create the $40 Google budget (needs Billing
   Account Costs Manager on the billing account), or will you create it by
   hand?
3. **Soak length:** 7 days proposed for phase D.
4. **After decommission:** merge `cashight-gke` back into `cashight-v2`, or
   keep `cashight-gke` as the v2 branch and retire `cashight-v2`?
