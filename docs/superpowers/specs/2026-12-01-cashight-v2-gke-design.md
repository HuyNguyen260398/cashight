# Cashight v2 on GKE Autopilot — design

Date: 2026-12-01 · Branch base: `cashight-gke` (cut from `cashight-v2` at `81999f2`) · Status: draft, awaiting approval

Revised 2026-12-01 after a live check of both clouds: v2 minimal is **not
running** (see §1), so this is a **greenfield build** on GKE, not a migration
from a live EKS stack. The GKE stack is **independent of the v2 stack**: it has
its own AWS data plane (§4.8) and shares only the few dependencies listed in
§4.9. Google Cloud project: the existing **`cashight`**.
Domain: the GKE stack has its own hostnames, **`cashight-gcp.nghuy.link`** (web
app) and **`api.cashight-gcp.nghuy.link`** (API); `cashight-v2.nghuy.link`
stays with the full v2 platform, unchanged (§4.7).

Supersedes: the compute half of
`2026-11-08-cashight-v2-minimal-design.md` (EKS on Fargate). Everything in that
spec that is not about where the API pod runs still applies and is referenced
below by section number ("minimal §x").

## 1. Intent

v2 minimal passed its acceptance (`docs/v2-minimal.md` §12) on 2026-11-15 and
was torn down the same day because of its cost: **≈ $187–193/month**, almost
all of it fixed overhead around one 0.25 vCPU pod: the EKS control plane ($73),
the NAT gateway (≈ $48), the ALB (≈ $29–32) and two system pods on Fargate
(CoreDNS and the Load Balancer Controller, ≈ $22).

State verified on 2026-12-01:

- AWS: no EKS cluster, no worker Lambdas (`cashight-v2-parser-worker` does not
  exist), no `api.cashight-v2.nghuy.link` record, `terraform/v2-minimal` state
  empty, `V2_TARGET=full`. The persistent v2 resources (`terraform/v2`) are
  intact: DynamoDB `cashight-v2`, the uploads/statements/cost-exports/frontend
  buckets, both parse queues and their DLQs, CloudFront for
  `cashight-v2.nghuy.link`, the `nghuy.link.` zone and the GitHub OIDC
  provider. Of these, the GKE stack uses only the zone and the OIDC provider
  (§4.9).
- Google: project `cashight` (billing linked, the user is Owner) holds only
  the default VPC and the default compute service account. No GKE cluster
  exists on the billing account (its only other project, `feedzydev`, has the
  GKE API disabled), so the free-tier credit is available.

So **v2 has no running API today**. A cost comparison of AWS, Google and
Azure for exactly this workload (2026-12-01) put the same minimal setup at
**≈ $30/month on GKE Autopilot**, cheap enough to keep always on:

- GKE's free tier credits $74.40/month per billing account, which covers the
  cluster management fee of **one** Autopilot or zonal cluster.
- Autopilot bills Pod requests only; system pods (DNS, the Gateway controller,
  logging agents) are not billed.
- Autopilot nodes can egress directly, so there is no NAT gateway.
- The global external Application Load Balancer costs one forwarding-rule
  block ($0.025/h ≈ $18.25/month).

**Decided with the user (2026-12-01):** run the v2 minimal setup on **GKE
Autopilot in `asia-southeast1` (Singapore)**, in the existing project
`cashight`, built greenfield, under the new domain **`cashight-gcp.nghuy.link`**
(web app on AWS CloudFront, API at `api.cashight-gcp.nghuy.link` on GKE). The
API pod's compute and ingress are on Google; the web app's hosting, sign-in
and a **data plane of its own** (DynamoDB table, S3 buckets, SQS queues and
worker Lambdas, all named `cashight-gcp…`, §4.8) are on AWS. The stack starts
with empty data; v2's data stays where it is. Nothing in v2 (its Terraform
roots, data, workflows, the `V2_TARGET` variable, v2 minimal's code apart from
the shared IAM module refactor in §4.2) is changed, and v2's lifecycle is out
of scope.

### 1.1 Branching

All GKE work lives on the long-lived branch **`cashight-gke`**, cut from
`cashight-v2` at `81999f2` (v2 minimal's go-live record).

- Feature branches for this work are created from `cashight-gke`, and their
  pull requests target `cashight-gke`, with no exceptions. Nothing goes into
  `cashight-v2` or `main`.
- `v2-gke-release.yaml` triggers only on pushes to `cashight-gke` and on
  `workflow_dispatch` (§6), and both CI identities trust only
  `refs/heads/cashight-gke` (§4.2, §10). It neither reads nor sets
  `V2_TARGET`; v2's workflows are not changed.
- Terraform roots are applied from a workstation checkout of `cashight-gke`.
  The GKE stack has three roots: `terraform/v2-gke-data` (§4.8),
  `terraform/v2-gke` (§4.2) and `terraform/v2-workers` (§4.5). None of them
  reads `terraform/v2` state. The only edit to `terraform/v2-minimal` is the
  shared IAM module refactor (§4.2), with identical rendered JSON.

## 2. Goals, non-goals, anti-goals

**Goals**

- `api.cashight-gcp.nghuy.link` is served by one `cashight-api` pod on a GKE
  Autopilot cluster, with the same behaviour as v2 minimal: every route except
  the AI summaries, which answer 404 (minimal §5.4).
- `cashight-gcp.nghuy.link` serves the v2 web app (static export, AI summaries
  off) from its own CloudFront distribution and bucket, calls only
  `api.cashight-gcp.nghuy.link`, and signs in through the shared Cognito pool.
- Steady-state cost of **≤ $40/month** for everything that changes (GKE, load
  balancer, Artifact Registry, Cloud Logging), verified from billing after a
  week. The stack's own AWS items (data plane, worker Lambdas, web app
  hosting, Route 53 records) stay under $1 (§8).
- **Independent of v2:** its own data plane in `terraform/v2-gke-data` (§4.8).
  No GKE root reads `terraform/v2` state, no GKE resource, manifest or
  workflow names a `cashight-v2` resource, and nothing in the GKE stack reads
  or sets `V2_TARGET`. The only shared dependencies are listed in §4.9.
- **Go-live is safe on the first request:** the `cashight-gcp.nghuy.link` and
  `api.cashight-gcp.nghuy.link` records are created only after the API
  certificate is `ACTIVE`, a release has passed the full gate through
  `--connect-to` the static IP, and the web app is in its bucket, so neither
  hostname ever serves a TLS error, an empty site or an unverified build. Both
  can be taken offline again by removing the records (`dns_live = false`).
- The same release gate as minimal: deploy by digest, wait for rollout, prove
  the new revision on `/health`, run the smoke suite, roll back automatically on
  failure (minimal §6.1).
- Keyless CI on both clouds: GitHub OIDC into AWS (a new role,
  `cashight-gke-github-ci`, §4.2) and into Google Cloud (Workload Identity
  Federation). No long-lived keys anywhere.
- Every piece is reproducible from Terraform and repo manifests.

**Non-goals**

- Moving or copying data. The GKE stack starts with empty data (§4.8); v2's
  data (DynamoDB `cashight-v2`, its buckets and queues) stays where it is and
  is neither read nor changed. The only data copied is the set of
  authorization records from v1's table (§4.8), as v2 already does. The only
  change to a shared resource is additive: a new, dedicated Cognito app
  client on the shared user pool (§4.7). v1's app clients are not touched.
- Changing anything in v2: `terraform/v2`, its data, v2's workflows,
  `V2_TARGET`, v2 minimal's code (apart from the shared IAM module refactor,
  §4.2) and v2's lifecycle, including whether v2 minimal is ever retired.
- Moving the web app's hosting off AWS. It gets a new CloudFront distribution
  on AWS; `cashight-v2.nghuy.link` and its distribution are not changed.
- Moving the parse workers. They stay SQS-triggered Lambdas (minimal §4.4).
- Changing v1's behaviour or the ephemeral full v2 platform
  (`terraform/platform`). No v1 file is touched; in particular
  `terraform/cognito.tf` and `main`'s security-hardening test, which keeps
  v2 redirects out of the production SPA client (commit `50acba8`), stay as
  they are.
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
- Any coupling to v2: a GKE root reading `terraform/v2` state, a GKE resource
  or manifest naming a `cashight-v2` resource (other than the stack's own
  `cashight-v2-gke*` names), or a GKE workflow reading or setting `V2_TARGET`.
- A cluster teardown that can delete data: the data plane is a separate root
  that `scripts/v2-gke/teardown.sh` never touches.
- Two Terraform roots declaring the `cashight-gcp` worker Lambdas, or two
  workflows deploying them.
- Any change to v1's Cognito app clients (`spa`, `dev`, `smoke`), or a
  `cashight-gcp` redirect on any client other than the dedicated one.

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
- **TLS before go-live:** the API certificate must be issued **before** DNS
  moves, so it uses Certificate Manager with **DNS authorization** (a CNAME in
  Route 53), not a load-balancer-authorized certificate.
- **Terraform state** stays in `cashight-tfstate` (S3 + KMS
  `alias/cashight-tfstate`), applied from the workstation like every other root.
  The Google provider authenticates with Application Default Credentials on the
  workstation (`gcloud auth application-default login`).
- **Google Cloud project:** the existing project **`cashight`** (number
  `407242879910`), billing already linked. Verified 2026-12-01: no GKE cluster
  on the billing account; quotas in `asia-southeast1` and global are ample
  (8 static and 8 in-use IPs, 15 forwarding rules, 100 regional CPUs). The
  project predates v2 and may hold the Google OAuth client used by v1 sign-in,
  so **nothing in this design deletes the project**; teardown removes only
  what `terraform/v2-gke` created. The billing account ID goes only into the
  gitignored `terraform.tfvars` (for the optional budget), not into the repo.
- Every place that needs the project ID takes `var.project_id`.

## 4. Architecture

```
Browser ── cashight-gcp.nghuy.link (Route 53 alias → new CloudFront
   │        distribution + S3 bucket, terraform/v2-gke AWS side)
   │        sign-in: dedicated app client cashight-gcp-spa on the
   │        Cognito pool shared with v1 (client owned by terraform/v2-gke)
   │
   └── api.cashight-gcp.nghuy.link  (Route 53 A record → global static IP)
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
   AWS ap-southeast-1, own data plane (terraform/v2-gke-data):
   DynamoDB cashight-gcp, S3 cashight-gcp-{uploads,statements,cost-exports};
   plus Cost Explorer / Billing and the shared pool's Cognito JWKS

cashight-gcp-uploads ─(S3→SQS)─► cashight-gcp-parse ─► Lambda cashight-gcp-parser-worker
                                cashight-gcp-invoice-parse ─► Lambda cashight-gcp-invoice-parser-worker
                                (workers: terraform/v2-workers)
```

### 4.1 What moves, what stays

| Piece | v2 minimal (as accepted; torn down 2026-11-15) | v2 on GKE |
|---|---|---|
| API compute | EKS Fargate pod | GKE Autopilot pod |
| Control plane | EKS `cashight-v2-min`, $73 | GKE Autopilot `cashight-v2-gke`, covered by free tier |
| Ingress | ALB + AWS Load Balancer Controller pod | GKE Gateway → global external ALB (no in-cluster controller pod) |
| API certificate | ACM (`terraform/v2`) | Certificate Manager, DNS-authorized in Route 53 |
| Egress | NAT gateway + S3/DynamoDB gateway endpoints | Direct from Autopilot nodes (public node IPs) |
| AWS credentials | IRSA (EKS OIDC provider) | Projected KSA token + AWS IAM OIDC provider for the GKE issuer |
| Image registry | ECR `cashight-backend` | Artifact Registry `asia-southeast1-docker.pkg.dev/<project>/cashight` |
| App logs | Fargate Fluent Bit → CloudWatch, 7 days | Cloud Logging (default `_Default` bucket) |
| Parse workers | `cashight-v2-*-worker` Lambdas in `terraform/v2-minimal` | Same definitions under `cashight-gcp-*-worker` names, in `terraform/v2-workers` (§4.5) |
| Hostnames | `cashight-v2.nghuy.link`, `api.cashight-v2.nghuy.link` | `cashight-gcp.nghuy.link`, `api.cashight-gcp.nghuy.link` (§4.7) |
| Web app hosting | CloudFront + bucket in `terraform/v2` | New CloudFront + bucket in `terraform/v2-gke` (AWS side) |
| Data (table, buckets, queues, DLQs) | `terraform/v2`: `cashight-v2`, `cashight-v2-*` | own root `terraform/v2-gke-data`: `cashight-gcp`, `cashight-gcp-*`, starts empty (§4.8) |
| Route 53 zone | `nghuy.link.` | same zone, distinct records (§4.9) |
| Cognito SPA client | v1's `spa` client (v1 root `terraform/cognito.tf`) | dedicated client `cashight-gcp-spa` in `terraform/v2-gke`, same pool (§4.2, §4.7) |
| Uptime check | `terraform/grafana` (`health_url`) | Google Cloud Monitoring uptime check in `terraform/v2-gke` (§4.2) |
| CI deploy | `v2-minimal-release.yaml` (selected by `V2_TARGET`), AWS OIDC | `v2-gke-release.yaml` (push to `cashight-gke`, no `V2_TARGET`), AWS OIDC + Google WIF |

### 4.2 New Terraform root: `terraform/v2-gke/`

Persistent lifecycle (always-on). State key `cashight/v2-gke/terraform.tfstate`.
It has **both** the `google` and `aws` providers and reads two remote states
through `terraform_remote_state`: `terraform/v2-gke-data` (the data ARNs for
the API role, §4.8) and v1's root (`cognito_user_pool_id`, the way
`terraform/v2/main.tf` reads it). It reads no `terraform/v2` state.

Google side:

- **Project services:** `container`, `compute`, `artifactregistry`,
  `certificatemanager`, `iam`, `iamcredentials`, `sts`, `logging`,
  `monitoring`, `billingbudgets`. Enabled with `disable_on_destroy = false`.
- **Network:** a dedicated VPC `cashight-v2-gke` with one subnet in
  `asia-southeast1` and secondary ranges for Pods and Services (VPC-native,
  required by Gateway). No Cloud Router, no Cloud NAT.
- **GKE Autopilot cluster `cashight-v2-gke`:**
  - `enable_autopilot = true`, location `asia-southeast1`.
  - **Release channel `REGULAR`.** A Terraform test fails for `EXTENDED`.
  - Workload Identity is on (Autopilot default). It is not needed by the app
    (the app talks to AWS, not Google APIs), only by Google's own agents.
  - **Control-plane access:** the **DNS-based control-plane endpoint** is
    enabled with external traffic allowed, and the **IP-based endpoint is
    disabled** (`ip_endpoints_config { enabled = false }`), so the control
    plane has no public IP open to the internet. Access is gated by IAM:
    DNS-endpoint access needs `container.clusters.connect`, which
    `roles/container.clusterViewer` includes (verified 2026-12-01). GitHub
    runners have no fixed IP, so this also avoids a `0.0.0.0/0` authorized
    network. The workstation's `kubectl` and Terraform's `kubernetes`
    provider use the DNS endpoint too. *Fallback, only if the API rejects
    disabling the IP endpoint for this cluster shape: keep it enabled with
    authorized networks limited to the workstation's IP, and say so in the
    doc.*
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
  `api.cashight-gcp.nghuy.link`, a Google-managed certificate using it, a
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
- **Uptime check:** a `google_monitoring_uptime_check_config`
  `cashight-gcp-api-health` on `https://api.cashight-gcp.nghuy.link/health`
  (HTTPS, port 443, certificate validated), created **only when
  `dns_live = true`** (count 0 otherwise), so it never probes a hostname that
  does not resolve. It costs nothing: executions are billed per region beyond
  1 million per project per month, and a 60 s check from every region stays
  far below that. Since 2026-12-07 an alert policy emails `alert_email` when
  it fails (§12, question 3).

AWS side (same root):

- **IAM OIDC provider** for the GKE cluster's issuer URL, client ID
  `sts.amazonaws.com`.
- **IAM role `cashight-v2-gke-api`**, trusted by that provider only for
  `sub = system:serviceaccount:cashight:cashight-api` and
  `aud = sts.amazonaws.com`. Its permissions are **exactly** v2 minimal's
  `cashight-v2-min-api` statements (union of `api` and `aws-api`, minus
  `GetGeminiKey`), applied to **this stack's** table and buckets (ARNs from
  `terraform/v2-gke-data`). To avoid a third hand-copied list, the statements
  move into a small shared module `terraform/modules/cashight_api_access`
  (takes the ARNs, outputs the policy JSON) that both `terraform/v2-minimal`
  (with v2's ARNs, as today) and `terraform/v2-gke` (with the `cashight-gcp`
  ARNs) use.
  `terraform/v2-minimal` has no state to plan against, so the check is that the
  rendered JSON is byte-identical before and after the refactor (compared with
  `terraform console` on the workstation).
- **Web app hosting for `cashight-gcp.nghuy.link`**, a copy of
  `terraform/v2/edge.tf`'s frontend half with its own names: S3 bucket
  `cashight-gcp-frontend-<account>` (private, versioned, SSE, public access
  blocked), origin access control, the SPA router CloudFront function, a
  response headers policy `cashight-gcp-frontend-security-headers` (same
  headers), a CloudFront distribution (`PriceClass_200`, alias
  `cashight-gcp.nghuy.link`), and an ACM certificate for the hostname in
  **`us-east-1`** (an aliased `aws` provider), DNS-validated in Route 53. The
  bucket, distribution and certificate exist from the first apply; only the
  DNS alias waits for go-live.
- **Cognito app client `cashight-gcp-spa`** on the shared v1 user pool (pool
  ID from v1's remote state, `cognito_user_pool_id`): public PKCE client
  (`generate_secret = false`), authorization-code flow only, the same scopes,
  identity providers and token settings as v1's `spa` client (including
  refresh-token rotation), callback `https://cashight-gcp.nghuy.link/auth/callback/`
  and logout `https://cashight-gcp.nghuy.link/signin/` only. Output
  `gcp_spa_client_id` feeds the repo variable `GKE_COGNITO_SPA_CLIENT_ID`
  (SPA build) and the overlay's `COGNITO_CLIENT_IDS`. A Terraform test pins
  both URL lists exactly and asserts no `localhost` or `cashight-v2` URL.
- **Route 53 records** in `nghuy.link.`:
  - the DNS-authorization CNAME for Certificate Manager and the ACM
    validation record for the web app (from the first apply);
  - **only when `dns_live = true`** (go-live, §7): `api.cashight-gcp.nghuy.link`
    A (TTL 60) → the static IP (no AAAA; the static IP is IPv4 only), and
    `cashight-gcp.nghuy.link` A and AAAA aliases → the new distribution.
    Neither record exists today, so both are created, not imported.

- **IAM role `cashight-gke-github-ci`** for the GKE release workflow, trusted
  through the account's existing GitHub OIDC provider (account-level,
  referenced with a data source) for exactly
  `repo:HuyNguyen260398/cashight:ref:refs/heads/cashight-gke`. Its
  statements are scoped to this stack's own resources: `SpaDeploy` and
  `SpaInvalidate` on **the new bucket and distribution only**,
  `ReadSmokeClientSecret` (`DescribeUserPoolClient` on the shared pool, for
  the smoke token), and the worker Lambda update/publish/alias statement
  `DeployGkeWorkers` on the two `cashight-gcp-*-worker` functions only. No
  data-plane, ECR or EKS permissions (images go to Artifact Registry), and no
  resource ARN names a `cashight-v2` resource. The existing
  `cashight-v2-github-ci` role is left unchanged.

Kubernetes bootstrap (same root, `kubernetes` provider against the new
cluster), for the same reason as minimal §4.3 (CI's namespace-scoped rights
cannot create cluster-scoped objects):

- Namespace `cashight`.
- `LimitRange cashight-defaults` with default requests `250m` / `256Mi`.
  Autopilot bills requests, so a container without them must not get
  Autopilot's larger defaults by accident.
- `RoleBinding cashight-ci-edit`: ClusterRole `edit` in `cashight` for the user
  `cashight-v2-gke-ci@<project>.iam.gserviceaccount.com`.
- `Role cashight-ci-gateway` + `RoleBinding cashight-ci-gateway` in `cashight`
  for the same user: `get`, `list`, `watch`, `create`, `update`, `patch`,
  `delete` on `gateways` and `httproutes` (`gateway.networking.k8s.io`) and
  `healthcheckpolicies` (`networking.gke.io`). The built-in `edit` ClusterRole
  only covers CRDs that opt into aggregation, which these may not; without the
  Role, CI's `kubectl apply -k` would be forbidden on the Gateway objects. The
  plan checks it with `kubectl auth can-i … --as=<ci-sa-email>`.

**No mutual exclusion with v2.** The GKE stack shares no hostname, queue,
worker Lambda, table, bucket or workflow variable with v2 minimal or the full
ephemeral platform, so it can run alongside either. `terraform/v2-gke` has no
precondition on v2's EKS clusters, and no v2 script gains a guard.

### 4.3 Kubernetes manifests: `deploy/cashight/overlays/v2-gke/`

A copy of `overlays/v2-minimal`, then changed. It does **not** use
`deploy/cashight/base` (same reasoning as minimal §4.3).

- `serviceaccount.yaml`: `cashight-api` **without** the
  `eks.amazonaws.com/role-arn` annotation. `automountServiceAccountToken: false`
  on the ServiceAccount; the pod mounts only the projected AWS token below.
- `deployment.yaml`: identical to minimal's (`maxSurge 1 /
  maxUnavailable 0`, Downward-API `POD_TEMPLATE_HASH`, probes, security
  context, read-only root FS, `/tmp` emptyDir, requests and limits
  `250m` / `256Mi`), plus:
  - a **45 s drain** (`SHUTDOWN_DELAY_MS: "45000"`, minimal's is 5 s) and
    `terminationGracePeriodSeconds: 90`, revised 2026-12-06: after a pod's
    `/readyz` turns 503 the global load balancer kept sending it requests for
    up to 21 s, so with 5 s the first rolling releases got 503
    `failed_to_connect_to_backend` and rolled back;
  - **2 replicas** with a soft zone spread and a `PodDisruptionBudget`
    (`minAvailable: 1`, `unhealthyPodEvictionPolicy: AlwaysAllow`), revised
    2026-12-06: with 1 replica, Autopilot's node consolidation evicted the
    only pod right after the first release, which can leave the API briefly
    without a backend;
  - a **projected volume** `aws-iam-token` with a
    `serviceAccountToken` source, `audience: sts.amazonaws.com`,
    `expirationSeconds: 3600`, mounted read-only at
    `/var/run/secrets/aws-iam-token/serviceaccount`;
  - env `AWS_ROLE_ARN` (the role from §4.2),
    `AWS_WEB_IDENTITY_TOKEN_FILE=/var/run/secrets/aws-iam-token/serviceaccount/token`,
    `AWS_REGION=ap-southeast-1`, `AWS_STS_REGIONAL_ENDPOINTS=regional`;
  - `nodeSelector: kubernetes.io/arch: amd64` (explicit; Autopilot default).
- `env.yaml`: same keys as minimal's, including
  `AI_SUMMARY_ENABLED: "false"` and the shared pool's `COGNITO_USER_POOL_ID`,
  with this stack's values: `TABLE_NAME: cashight-gcp`,
  `STATEMENTS_BUCKET` / `UPLOAD_BUCKET` / `EXPORT_BUCKET` set to the
  `cashight-gcp-{statements,uploads,cost-exports}-<account>` names from
  `terraform/v2-gke-data`'s outputs,
  `ALLOWED_ORIGIN: https://cashight-gcp.nghuy.link` and
  `COGNITO_CLIENT_IDS: <gcp_spa_client_id>,<smoke client id>` (v1's `spa`
  client is not accepted). No value names a `cashight-v2` resource.
- `service.yaml`: same Service. Container-native load balancing via NEG
  (`cloud.google.com/neg: '{"ingress": true}'` is implied for Gateway on
  VPC-native clusters; set it explicitly).
- **Gateway API instead of Ingress:**
  - `gateway.yaml`: `Gateway cashight`, class
    `gke-l7-global-external-managed`, listeners HTTP:80 and HTTPS:443,
    `spec.addresses` → `NamedAddress cashight-v2-gke-api`, annotation
    `networking.gke.io/certmap: cashight-v2-gke`.
  - `httproute.yaml`: `HTTPRoute cashight-api` on the HTTPS listener,
    host `api.cashight-gcp.nghuy.link`, `/` → `cashight-api:8080`;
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

### 4.5 Workers: a root of their own, created fresh

The GKE stack's two worker Lambdas, their roles, log groups and SQS event
source mappings are created by a new small root **`terraform/v2-workers/`**
(state key `cashight/v2-workers/terraform.tfstate`), so the always-on workers
do not depend on any compute root:

- The resource blocks are copied from `terraform/v2-minimal/workers.tf` with
  the same code, packaging, memory, timeouts and reserved concurrency, under
  this stack's names: functions (and their roles)
  `cashight-gcp-parser-worker` and `cashight-gcp-invoice-parser-worker`. They
  read the queue, table and bucket names and ARNs from `terraform/v2-gke-data`
  (§4.8). `terraform/v2-minimal/workers.tf` is not changed: its functions are
  named `cashight-v2-*` and cannot clash.
- The first apply creates the functions with the placeholder package and the
  `live` alias at version 1; the first release (§6) deploys the real code.
  Until then the event source mappings deliver to a placeholder, which is
  harmless: nothing can upload before the API exists.
- `scripts/v2-workers/deploy-workers.sh` is a copy of
  `scripts/v2-minimal/deploy-workers.sh` with the `cashight-gcp` function
  names; minimal's script is not changed.
- The PDF password stays in v1's SSM parameter `/cashight/prod/pdf-password`,
  which the parser worker reads (read-only), as v2 minimal's did (§4.9).

`v2-gke-release.yaml` is the only workflow that deploys these functions.

### 4.6 Region and latency

Google `asia-southeast1` and AWS `ap-southeast-1` are both Singapore. Every
API request makes one or more AWS calls (DynamoDB, S3 presign is local,
Cost Explorer is remote anyway). Expect +1–3 ms per AWS call compared with
in-VPC calls on EKS. The dashboard makes a handful of DynamoDB queries per
load, so the added latency is under ~20 ms. Acceptable for a single-user app.

### 4.7 Domain `cashight-gcp.nghuy.link` and sign-in

Decided with the user (2026-12-01): the GKE stack gets its own hostnames, the
web app at **`cashight-gcp.nghuy.link`** and the API at
**`api.cashight-gcp.nghuy.link`**. `cashight-v2.nghuy.link` and
`api.cashight-v2.nghuy.link` stay with the full ephemeral v2 platform
(`terraform/v2`, `terraform/platform`) and are not changed.

The origin is baked into several places, and each gets the new one:

| Where | Change | Owner / how applied |
|---|---|---|
| API `ALLOWED_ORIGIN` | `https://cashight-gcp.nghuy.link` | overlay `v2-gke/env.yaml` (§4.3) |
| SPA build | `NEXT_PUBLIC_APP_ORIGIN=https://cashight-gcp.nghuy.link`, `NEXT_PUBLIC_API_BASE_URL=https://api.cashight-gcp.nghuy.link` | `v2-gke-release.yaml` SPA job (§6) |
| Smoke suite | `APP_URL` / `API_URL` for the new hostnames | `v2-gke-release.yaml` |
| S3 CORS on the `cashight-gcp` uploads and cost-exports buckets (presigned PUT / GET from the browser) | `allowed_origins = ["https://cashight-gcp.nghuy.link"]`, nothing else | `terraform/v2-gke-data` (§4.8) |
| Sign-in client | a **dedicated** app client `cashight-gcp-spa` whose only callback is `https://cashight-gcp.nghuy.link/auth/callback/` and only logout is `https://cashight-gcp.nghuy.link/signin/`; the SPA build uses its ID (`NEXT_PUBLIC_COGNITO_CLIENT_ID`), and the API accepts it (`COGNITO_CLIENT_IDS`) | `terraform/v2-gke` (§4.2), on the pool ID from v1's remote state. Decided with the user 2026-12-02: `main`'s security hardening (`50acba8`) keeps v2 redirects off the production `spa` client, so v1 is not edited. |
| Uptime check | Cloud Monitoring check on `https://api.cashight-gcp.nghuy.link/health` | `terraform/v2-gke` (§4.2), created with `dns_live = true` |

The dedicated client and the data plane's CORS rules exist **before
go-live** (plan Tasks 2a and 3). A browser cannot be pointed at the static IP
the way `curl --connect-to` can, so `go-live.sh` checks them with the AWS CLI
(the dedicated client's callback and logout URLs, both `cashight-gcp`
buckets' CORS origins) before it creates the records, and plan Task 11 then
verifies a real sign-in and an upload in the browser.

### 4.8 Data plane: `terraform/v2-gke-data`

A new persistent root, state key `cashight/v2-gke-data/terraform.tfstate`,
`aws` provider only, `ap-southeast-1`. It is separate from `terraform/v2-gke`
so that the cluster's teardown can never delete data:
`scripts/v2-gke/teardown.sh` never runs Terraform in it, and no script
destroys it. It is copied from `terraform/v2/data.tf` with every safeguard
kept and this stack's names:

- DynamoDB table **`cashight-gcp`**: `PAY_PER_REQUEST`, `PK`/`SK`, TTL on
  `expiresAtEpoch`, point-in-time recovery, `deletion_protection_enabled =
  true`, server-side encryption.
- S3 buckets **`cashight-gcp-uploads-<account>`**,
  **`cashight-gcp-statements-<account>`** and
  **`cashight-gcp-cost-exports-<account>`**, each with SSE (AES256), a full
  public-access block, `BucketOwnerEnforced` ownership, a bucket policy that
  denies insecure transport, and v2's lifecycle rules (uploads and exports
  expire after one day; the statements bucket is versioned with 90-day
  noncurrent expiry; incomplete multipart uploads abort after one day).
- CORS: uploads allows `PUT` and cost exports allows `GET`, both **only**
  from `https://cashight-gcp.nghuy.link`.
- SQS **`cashight-gcp-parse`** and **`cashight-gcp-invoice-parse`**
  (visibility timeout 360 s, SSE, redrive after 3 receives) with DLQs
  **`cashight-gcp-parse-dlq`** and **`cashight-gcp-invoice-parse-dlq`**
  (14-day retention), and queue policies that admit `s3:SendMessage` only
  from the uploads bucket in this account.
- The uploads bucket notification, with v2's prefixes:
  `uploads/statements/*.pdf` → parse, `uploads/aws-invoices/*.pdf` →
  invoice-parse.
- Outputs: table name and ARN, the three bucket names and ARNs, both queue
  URLs and ARNs (the same output names as `terraform/v2`, so the shared IAM
  module and the worker blocks take them unchanged).

The data plane **starts empty**; nothing is migrated from v2. The API
authorizes every request on an `AUTHZ#<sub>` / `PROFILE` record, which v1's
`auth-guard` writes only to v1's table, so before the first release the
records are copied from v1's table with the existing
`scripts/v2/seed-authz.ts --source cashight --target cashight-gcp` (reads v1
only, writes only the target, prints counts). This includes the smoke
client's record, without which every smoke request returns 403. It is re-run
after any new first sign-in on v1.

### 4.9 Shared dependencies

The GKE stack shares only these with anything else, and changes none of them
except by adding its own records or client:

- **v1's Cognito user pool** (its ID from v1's remote state): the dedicated
  `cashight-gcp-spa` client is added to it; the smoke suite mints tokens from
  v1's existing smoke client; the API validates tokens against its JWKS.
- **v1's SSM parameter `/cashight/prod/pdf-password`**, read-only by the
  parser worker (§4.5), and v1's table, read once per run of the
  authorization seed (§4.8).
- **The Route 53 zone `nghuy.link.`**, with records only for
  `cashight-gcp.nghuy.link`, `api.cashight-gcp.nghuy.link` and their
  certificate validations.
- **The account-level GitHub OIDC provider**, referenced with a data source.
- **The AWS account itself.**

No GKE root reads `terraform/v2` state, and nothing in the stack names a
`cashight-v2` resource or uses `V2_TARGET`.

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

A copy of `v2-minimal-release.yaml`, then changed. It runs on every push to
`cashight-gke` (on the release paths) and on `workflow_dispatch`, with no
condition on a repository variable: it neither reads nor sets `V2_TARGET`, and
v2's workflows are not changed. Every run deploys the image, the workers, the
API and the SPA. Deploying the SPA before go-live is harmless: the bucket is
reachable only through its distribution, and sign-in redirects only to
`cashight-gcp.nghuy.link`. Jobs do **not** set `environment:` (minimal §6.1).

1. **Image:** authenticate to Google with
   `google-github-actions/auth` (WIF, service account `cashight-v2-gke-ci`),
   `gcloud auth configure-docker asia-southeast1-docker.pkg.dev`, build amd64
   with `--provenance=false` (a single manifest, so the registry's
   untagged-image cleanup can never delete part of a deployed digest), push
   `<sha>-amd64`, resolve the digest.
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
   and prints the bare `<ip>` as `connect_to` when the hostname does not
   resolve to that IP yet (before go-live), else nothing. `wait-revision.sh`
   (`CONNECT_TO`) and `smoke-serverless.mjs` (`SMOKE_API_CONNECT_TO`) already
   take a bare target and keep the API hostname for TLS and the Host header.
6. Smoke with `SMOKE_EXPECT_AI_SUMMARY_DISABLED=true`, as minimal.
7. On failure: `rollback.sh` (kubectl undo + Lambda aliases back), fail the job.
8. **SPA:** after the API gate passes, built with the `cashight-gcp` origins
   (§4.7) and deployed to the new bucket and distribution
   (`vars.GKE_FRONTEND_BUCKET`, `vars.GKE_CLOUDFRONT_DISTRIBUTION_ID`) with
   the GKE CI role, which can write no other bucket.

The deployed digest and the cluster go into the job summary.

## 7. Build and go-live

There is no live v2 API to protect, so this is a build, not a migration. The
order still ensures the hostnames only ever point at a verified release.

| Phase | What happens | User impact | Rollback |
|---|---|---|---|
| **A. Foundation** | `terraform/v2-gke-data` applied (empty table, buckets, queues, CORS for the `cashight-gcp` origin, §4.8) and the authorization records seeded from v1's table. `terraform/v2-gke` applied with `dns_live = false`: cluster, API certificate (DNS authorization, `ACTIVE`), web app bucket, distribution and `us-east-1` certificate, the dedicated Cognito client (§4.7). Cross-cloud identity proven (plan Task 4). | None (no `cashight-gcp` hostname resolves yet). | `scripts/v2-gke/teardown.sh`, which also removes the dedicated client. The data root stays: it is never part of a teardown. |
| **B. Workers** | `terraform/v2-workers` creates the `cashight-gcp` worker Lambdas (§4.5). | None. | `terraform destroy` on `v2-workers`. |
| **C. First release** | `v2-gke-release.yaml` on `cashight-gke` (the push that adds it, or a `workflow_dispatch`): image, workers, API, gate, then the SPA into the new bucket. Verified through `--connect-to` the static IP; the rollback drill runs here. | None. | Re-dispatch a known-good commit. |
| **D. Go-live** | `scripts/v2-gke/go-live.sh`: checks the API certificate, `/health` through the static IP, the last release run, `index.html` in the new bucket, the dedicated client's URLs and the `cashight-gcp` buckets' CORS origin (§4.7); then applies `terraform/v2-gke` with `dns_live = true` (creates the API `A 60 → static IP`, the web app aliases and the Cloud Monitoring uptime check) and runs the smoke suite through DNS. | `cashight-gcp.nghuy.link` becomes reachable. | `dns_live = false` (removes both records and the uptime check). |

The uptime check (§4.2) is created by the same apply as the DNS records, so it
never probes a hostname that does not resolve.

## 8. Cost target and verification

USD/month, 730 h, Singapore. Rates pulled from the Cloud Billing Catalog API on
2026-12-01 (services Kubernetes Engine and Networking); the static IP and node
IP lines are still to be confirmed (plan Task 1).

| Item | ≈ $/mo |
|---|---:|
| GKE cluster management fee ($0.10/h, SKU "Autopilot Kubernetes Clusters"), offset by the free-tier credit ($74.40) | 0 |
| Autopilot `cashight-api`, 2 pods (revised 2026-12-06 from 1), each 0.25 vCPU at $0.000055/mCPU-h (= $0.0548/vCPU-h) → 10.04 and 0.25 GiB at $0.006073/GiB-h → 1.11 | 22.30 |
| Global external ALB: forwarding-rule minimum ($0.025/h, covers up to 5 rules; the Gateway uses 2, HTTP and HTTPS) + data processing ($0.009/GiB in and out, Singapore) | 18.3–19 |
| Static external IP in use by the forwarding rule; external IPs on Autopilot nodes | 0–3.7 (verify) |
| Certificate Manager (first 100 certificates free) | 0 |
| Artifact Registry (0.5 GB free, then $0.10/GB) | 0–0.5 |
| Cloud Logging (50 GiB/project/month free) | 0 |
| Internet egress (API responses, a few GB) | < 1 |
| **Google subtotal** | **≈ 41–45** |
| New AWS data plane (`terraform/v2-gke-data`): DynamoDB on demand, three S3 buckets, two queues and their DLQs, for one user | < 0.10 |
| Worker Lambdas (`terraform/v2-workers`): a few invocations a month, inside the always-free tier | 0 |
| New AWS web app hosting: CloudFront distribution (inside the always-free 1 TB / 10 M requests), S3 bucket (a few MB), ACM certificate (free), Route 53 records (no new zone) | < 0.1 |
| **Total** | **≈ 41–46** |

The Cloud Monitoring uptime check has no line: it stays inside the free
1 million executions per project per month (§4.2). v2's persistent AWS stores
(≈ $2–5) are not part of this stack and are not counted. The GKE stack costs
≈ $41/month for an always-on API (≈ $30 with one pod), against ≈ $187–193/month for re-applying v2
minimal on EKS.

Verification (acceptance criteria):

- Before apply: confirm the remaining Google lines (static IP in use by a
  forwarding rule, Autopilot node external IPs, Certificate Manager, Artifact
  Registry storage, premium-tier egress to Asia) from the Cloud Billing Catalog
  API, and record the whole table in `docs/v2-gke.md`.
- Confirm in Billing → Reports that the GKE free-tier credit is applied to
  `cashight-v2-gke` (and that no other cluster on the billing account consumes
  it).
- About 7 days after go-live: record the actual Google run rate (Billing
  Reports for project `cashight` grouped by SKU, label
  `environment = v2-gke`) and confirm in AWS Cost Explorer that the stack's
  own AWS items (DynamoDB, S3, SQS, Lambda and CloudFront for the
  `cashight-gcp` resources) stay under $1.
- The optional Google budget (§4.2) at $40/month.

## 9. Acceptance criteria

1. `terraform/v2-gke-data` applies cleanly from an empty state (only
   additions) and a second plan shows no changes. `terraform test` pins the
   `cashight-gcp` names, `deletion_protection_enabled`, point-in-time
   recovery, the notification prefixes, and CORS origins of exactly
   `["https://cashight-gcp.nghuy.link"]`; the root contains no `cashight-v2`
   string.
2. `terraform/v2-gke` applies cleanly from an empty state. Its plan contains
   exactly one `google_container_cluster` with `enable_autopilot = true` and
   release channel `REGULAR`, no `google_container_node_pool`, no
   `google_compute_router_nat`, and no `google_service_account_key`.
   `terraform test` covers these and the WIF attribute condition.
3. A debug pod using the `cashight-api` ServiceAccount and projected token runs
   `aws sts get-caller-identity` and gets `assumed-role/cashight-v2-gke-api/…`.
   The same pod with a different ServiceAccount is denied.
4. `kubectl get pods -n cashight` shows exactly one `cashight-api` pod. The
   Gateway is `Programmed`, the certificate is `ACTIVE`, and
   `curl --connect-to` against the static IP returns `/health` → ok over a
   valid certificate before go-live.
5. `v2-gke-release.yaml` deploys a new digest end to end. A deliberately broken
   build (failing `/readyz`) is rolled back automatically and the job fails.
   CI's `kubectl auth can-i` checks pass for the Deployment, ConfigMaps,
   Gateway, HTTPRoutes and HealthCheckPolicy in `cashight`, and fail for any
   other namespace.
6. The smoke suite passes against `cashight-gcp.nghuy.link` and
   `api.cashight-gcp.nghuy.link` after go-live. Signing in at
   `https://cashight-gcp.nghuy.link` (Google and Cognito) returns to the app.
   Uploading the TPBank and VIB sample PDFs produces statements matching the
   expected values in `CLAUDE.md` (parsed by the `cashight-gcp` workers and
   stored in the `cashight-gcp` table and statements bucket). The summary
   routes answer 404 and the SPA shows no AI summary UI. v1 sign-in at
   `cashight.nghuy.link` still works, and a token minted by v1's `spa`
   client is rejected by the GKE API.
7. After phase B, `terraform plan` in `v2-workers` shows no changes, and no
   other root declares the `cashight-gcp` worker functions.
8. Within 5 minutes of go-live the Cloud Monitoring uptime check on
   `https://api.cashight-gcp.nghuy.link/health` passes, and it stays green for
   the following 7 days.
9. No resource in the GKE roots names or reads a v2 resource: no
   `terraform_remote_state` with key `cashight/v2/terraform.tfstate` in
   `terraform/v2-gke-data`, `terraform/v2-gke` or `terraform/v2-workers`; no
   `V2_TARGET` in `v2-gke-release.yaml` or `scripts/v2-gke`; and every
   `cashight-v2…` token in those roots, the workflow and the rendered overlay
   is one of this stack's own `cashight-v2-gke*` names.
10. `docs/v2-gke.md` covers prerequisites, apply, deploy, rollback, go-live,
    teardown, the security notes (cross-cloud trust, control-plane access,
    data independence) and the cost table with verified prices.
    `CLAUDE.md`'s command table links to it.
11. `pnpm test`, `pnpm tsc --noEmit`, `pnpm lint`, `terraform fmt/validate/test`,
    kubeconform for the new overlay (with Gateway API CRD schemas) and the
    existing platform checks pass.
12. No change to v1 resources (the v1 root's plan shows no changes; its
    Cognito clients are untouched), and no change to `terraform/v2`, v2's
    workflows or `terraform/platform`'s planned behaviour.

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
- **Sign-in:** `cashight-gcp.nghuy.link` signs in through its own public PKCE
  app client (no secret) whose only redirects are the two `cashight-gcp`
  URLs. v1's production `spa` client keeps only v1 redirects, as `main`'s
  security-hardening test requires. The GKE API accepts tokens from the
  dedicated client and the smoke client only, not from v1's `spa` client.
  The single-user allowlist (`ALLOWED_EMAIL`) is unchanged.
- **Control plane:** reachable only through the DNS-based endpoint, gated by
  IAM (`container.clusters.connect`); the IP-based endpoint is disabled (§4.2).
- **Data isolation:** the stack has its own table, buckets and queues
  (§4.8). The API role and the workers' roles grant access only to the
  `cashight-gcp` resources, the buckets' CORS rules admit only
  `https://cashight-gcp.nghuy.link`, and no GKE identity can read or write
  v2's data. The table has deletion protection and point-in-time recovery,
  the statements bucket is versioned, and the data root is never part of a
  teardown. The shared dependencies are only those in §4.9.
- **Shared project:** `cashight` is not dedicated to v2. Terraform enables
  services with `disable_on_destroy = false` and never manages project-level
  IAM beyond the CI service account's own bindings, so it cannot disturb
  anything else in the project.
- PCI and AI-payload rules in `CLAUDE.md` are unchanged. Summaries stay off.

## 11. Left to the builder

- Exact module boundaries inside `terraform/v2-gke` (one root with files per
  concern is fine; no module is required except
  `cashight_api_access`).
- Whether the Google budget is created by Terraform or by hand.
- Final pod requests after measuring on Autopilot (stay within the 1:1–1:6.5
  ratio).
- The control-plane fallback in §4.2, only if disabling the IP endpoint is
  rejected.

## 12. Open questions for the user

1. ~~Google Cloud project and billing~~ **Resolved 2026-12-01:** reuse project
   `cashight`; its billing account has no other GKE cluster.
2. **Budget:** should Terraform create the $40 Google budget (needs Billing
   Account Costs Manager on the billing account), or will you create it by
   hand?
3. ~~Uptime alerts~~ **Resolved 2026-12-07:** an email notification channel
   to `alert_email` (gitignored `terraform.tfvars`) and the alert policy
   `cashight-gcp-api-down` on the uptime check: more than one region failing
   for a minute (`terraform/v2-gke/monitoring.tf`). No cost: alerting is not
   billed before September 2027, and uptime-metric policies are exempt from
   the announced charges.
