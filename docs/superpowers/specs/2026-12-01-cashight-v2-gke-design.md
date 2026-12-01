# Cashight v2 on GKE Autopilot — design

Date: 2026-12-01 · Branch base: `cashight-gke` (cut from `cashight-v2` at `81999f2`) · Status: draft, awaiting approval

Revised 2026-12-01 after a live check of both clouds: v2 minimal is **not
running** (see §1), so this is a **greenfield build** on GKE, not a migration
from a live EKS stack. Google Cloud project: the existing **`cashight`**.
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
  provider.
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
API pod's compute and ingress are on Google; the web app's hosting, the data
plane and sign-in stay on AWS. v2 minimal on EKS is retired, not re-applied.

### 1.1 Branching

All GKE work lives on the long-lived branch **`cashight-gke`**, cut from
`cashight-v2` at `81999f2` (v2 minimal's go-live record).

- Feature branches for this migration are created from `cashight-gke`, and
  their pull requests target `cashight-gke`. One exception, additive (§4.7):
  the CORS origin in `terraform/v2` goes into `cashight-v2` (then merged
  forward). Nothing goes into `main`.
- `v2-minimal-release.yaml` triggers only on pushes to `cashight-v2` and only
  when `V2_TARGET == 'minimal'`, which is not set again (§7). Nothing merged
  into `cashight-gke` affects `cashight-v2`.
- `v2-gke-release.yaml` triggers only on pushes to `cashight-gke` (§6), and
  both CI identities trust only `refs/heads/cashight-gke` (§4.2, §10).
- Fixes to v2 on `cashight-v2` are merged forward
  (`git switch cashight-gke && git merge cashight-v2`) so the two do not
  drift. Never merge `cashight-gke` into `cashight-v2` before go-live (§7,
  phase D). Whether `cashight-gke` then merges back into `cashight-v2` or
  replaces it is an open question (§12).
- Terraform roots are applied from a workstation checkout of `cashight-gke`.
  `terraform/v2-minimal` is not applied again: its state is empty, and its
  workers move to `terraform/v2-workers` (§4.5). Its code stays for reference;
  `scripts/v2-minimal/apply.sh` refuses while `terraform/v2-gke` has a cluster
  (§4.2, mutual exclusion).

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
  week. The AWS-side items that stay (Lambdas, SQS, DynamoDB, S3, CloudFront,
  Route 53) remain at ≈ $2–5.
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

- Moving any data. DynamoDB `cashight-v2`, the three S3 buckets, both SQS
  queues and their DLQs, Cognito, Route 53 and the existing ACM certificates
  stay on AWS. The only changes are additive: the new origin in two
  buckets' CORS rules, and a new, dedicated Cognito app client on the shared
  user pool (§4.7). v1's app clients are not touched.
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
- Two v2 stacks running at once (GKE, the full ephemeral platform, or a
  re-applied v2 minimal). Their hostnames no longer collide, but they share the
  parse queues, the worker Lambdas and `V2_TARGET`.
- Two Terraform roots declaring the same worker Lambdas, or two workflows
  deploying them.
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
   AWS ap-southeast-1 (unchanged): DynamoDB cashight-v2, S3 ×3,
   Cost Explorer / Billing, Cognito JWKS

uploads bucket ─(S3→SQS)─► cashight-v2-parse ─► Lambda parser-worker        (unchanged)
                          cashight-v2-invoice-parse ─► Lambda invoice-parser-worker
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
| Parse workers | Lambdas in `terraform/v2-minimal` | Same definitions, created fresh by `terraform/v2-workers` (§4.5) |
| Hostnames | `cashight-v2.nghuy.link`, `api.cashight-v2.nghuy.link` | `cashight-gcp.nghuy.link`, `api.cashight-gcp.nghuy.link` (§4.7) |
| Web app hosting | CloudFront + bucket in `terraform/v2` | New CloudFront + bucket in `terraform/v2-gke` (AWS side) |
| Data, Route 53 zone | `terraform/v2` | unchanged (two CORS origins added, §4.7) |
| Cognito SPA client | v1's `spa` client (v1 root `terraform/cognito.tf`) | dedicated client `cashight-gcp-spa` in `terraform/v2-gke`, same pool (§4.2, §4.7) |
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

AWS side (same root):

- **IAM OIDC provider** for the GKE cluster's issuer URL, client ID
  `sts.amazonaws.com`.
- **IAM role `cashight-v2-gke-api`**, trusted by that provider only for
  `sub = system:serviceaccount:cashight:cashight-api` and
  `aud = sts.amazonaws.com`. Its permissions are **exactly** v2 minimal's
  `cashight-v2-min-api` statements (union of `api` and `aws-api`, minus
  `GetGeminiKey`). To avoid a third hand-copied list, the statements move into
  a small shared module `terraform/modules/cashight_api_access` (outputs the
  policy JSON) that both `terraform/v2-minimal` and `terraform/v2-gke` use.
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
  ID from `terraform/v2`'s `cognito_user_pool_id` output): public PKCE client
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
  through the account's existing GitHub OIDC provider (the one
  `terraform/v2/ci.tf` references) for exactly
  `repo:HuyNguyen260398/cashight:ref:refs/heads/cashight-gke`. Its
  statements: `SpaDeploy` and `SpaInvalidate` on **the new bucket and
  distribution only** (not `terraform/v2`'s), `ReadSmokeClientSecret`, and the
  worker Lambda update/publish/alias statement `DeployGkeWorkers`. No ECR or
  EKS permissions (images go to Artifact Registry). The existing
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

**Mutual exclusion** (as in minimal §4.1): only one v2 stack runs at a time.
The hostnames no longer collide, but every v2 stack consumes the same parse
queues, deploys the same worker Lambdas and is selected by the same
`V2_TARGET`. The `terraform/v2-gke` apply refuses while the EKS cluster
`cashight-v2` (full platform) or `cashight-v2-min` exists.
`scripts/platform/bring-up.sh` refuses while `terraform/v2-gke` reports
`dns_live = true`, and `scripts/v2-minimal/apply.sh` refuses while
`terraform/v2-gke` has a cluster.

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
  `AI_SUMMARY_ENABLED: "false"`, except
  `ALLOWED_ORIGIN: https://cashight-gcp.nghuy.link` and
  `COGNITO_CLIENT_IDS: <gcp_spa_client_id>,<smoke client id>` (v1's `spa`
  client is not accepted).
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

The two worker Lambdas, their roles, log groups and SQS event source mappings
were declared in `terraform/v2-minimal/workers.tf` and were destroyed with that
root on 2026-11-15. They do not exist now. They are recreated, with the same
definitions, by a new small root **`terraform/v2-workers/`** (state key
`cashight/v2-workers/terraform.tfstate`), so the always-on workers no longer
depend on any compute root:

- The resource blocks move verbatim from `terraform/v2-minimal/workers.tf`
  into `terraform/v2-workers`, and are **deleted** from `terraform/v2-minimal`
  (its state is empty, so no `removed` blocks are needed). Exactly one root
  declares the functions; a test in each root pins that.
- The first apply creates the functions with the placeholder package and the
  `live` alias at version 1; the first release (§6) deploys the real code.
  Until then the event source mappings deliver to a placeholder, which is
  harmless: nothing can upload before the API exists.
- `deploy-workers.sh` moves to `scripts/v2-workers/deploy-workers.sh`;
  `scripts/v2-minimal/deploy-workers.sh` becomes a one-line wrapper until v2
  minimal's workflow is deleted.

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
| S3 CORS on the uploads and cost-exports buckets (presigned PUT / GET from the browser) | `allowed_origins` becomes `[v2 origin, gcp origin]`, additive | `terraform/v2/main.tf` + `data.tf`. Made by a PR into **`cashight-v2`** and merged forward into `cashight-gke`, so applying `terraform/v2` from either branch keeps it. |
| Sign-in client | a **dedicated** app client `cashight-gcp-spa` whose only callback is `https://cashight-gcp.nghuy.link/auth/callback/` and only logout is `https://cashight-gcp.nghuy.link/signin/`; the SPA build uses its ID (`NEXT_PUBLIC_COGNITO_CLIENT_ID`), and the API accepts it (`COGNITO_CLIENT_IDS`) | `terraform/v2-gke` (§4.2), on the pool ID that `terraform/v2` already outputs. Decided with the user 2026-12-02: `main`'s security hardening (`50acba8`) keeps v2 redirects off the production `spa` client, so v1 is not edited. |
| Uptime check | `health_url = https://api.cashight-gcp.nghuy.link/health`, `api_live = true` | `terraform/grafana` tfvars, at go-live |

The dedicated client and the CORS edit must be live **before go-live**. A
browser cannot be pointed at the static IP the way `curl --connect-to` can,
so `go-live.sh` checks them with the AWS CLI (the dedicated client's callback
and logout URLs, both buckets' CORS origins) before it creates the records,
and plan Task 11 then verifies a real sign-in and an upload in the browser.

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
on push only when `V2_TARGET == 'gke'`. A `workflow_dispatch` run also runs the
image and deploy jobs while `V2_TARGET` is still `full` (the first release,
before go-live, §7); the SPA job always requires `V2_TARGET == 'gke'`. Jobs do
**not** set `environment:` (minimal §6.1).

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
   and prints `api.cashight-gcp.nghuy.link:443:<ip>` as `connect_to` when the
   hostname does not resolve to that IP yet (before go-live), else nothing.
   `wait-revision.sh` and `smoke-serverless.mjs` already accept a
   connect-to override (`SMOKE_API_CONNECT_TO`).
6. Smoke with `SMOKE_EXPECT_AI_SUMMARY_DISABLED=true`, as minimal.
7. On failure: `rollback.sh` (kubectl undo + Lambda aliases back), fail the job.
8. **SPA:** the same job, gated on `V2_TARGET == 'gke'`, built with the
   `cashight-gcp` origins (§4.7) and deployed to the new bucket and
   distribution (`vars.GKE_FRONTEND_BUCKET`, `vars.GKE_CLOUDFRONT_DISTRIBUTION_ID`)
   with the GKE CI role. It never touches `cashight-v2`'s bucket.

The deployed digest and the cluster go into the job summary.

## 7. Build and go-live

There is no live v2 API to protect, so this is a build, not a migration. The
order still ensures the hostnames only ever point at a verified release.

| Phase | What happens | User impact | Rollback |
|---|---|---|---|
| **A. Foundation** | `terraform/v2-gke` applied with `dns_live = false`: cluster, API certificate (DNS authorization, `ACTIVE`), web app bucket, distribution and `us-east-1` certificate. Cross-cloud identity proven (plan Task 4). The dedicated Cognito client exists, and the CORS edit (`terraform/v2`) is applied (§4.7). | None (no `cashight-gcp` hostname resolves yet). | `scripts/v2-gke/teardown.sh`; the teardown also removes the dedicated client; the CORS addition is harmless to leave. |
| **B. Workers** | `terraform/v2-workers` creates the worker Lambdas (§4.5). | None. | `terraform destroy` on `v2-workers`. |
| **C. First release** | `workflow_dispatch` of `v2-gke-release.yaml` with `skip_spa=true` while `V2_TARGET=full`: image, workers, API, gate. Verified through `--connect-to` the static IP; the rollback drill runs here. | None. | Re-dispatch a known-good commit. |
| **D. Go-live** | `scripts/v2-gke/go-live.sh`: checks the API certificate, `/health` through the static IP, the last release run, and the dedicated client's URLs and the CORS origins (§4.7); sets `V2_TARGET=gke` and dispatches the release so the SPA job fills the new bucket; then applies `terraform/v2-gke` with `dns_live = true` (creates the API `A 60 → static IP` and the web app aliases), points the uptime check at the new health URL, and runs the smoke suite through DNS. | `cashight-gcp.nghuy.link` becomes reachable. | `dns_live = false` (removes both records), `V2_TARGET=full`. |
| **E. Retire v2 minimal** | Nothing to destroy (torn down 2026-11-15). Confirm no leftover EKS/NAT/ALB/EIP tagged `v2-minimal`; delete `v2-minimal-release.yaml`; mark `docs/v2-minimal.md` superseded. ECR keeps its images (`terraform/v2` owns it; the full platform still uses it). | None. | `terraform/v2-minimal` code stays; re-applying it needs GKE torn down first (mutual exclusion). |

`terraform/grafana`'s uptime check probes `health_url`, which defaults to
`api.cashight-v2…`; go-live sets it to `https://api.cashight-gcp.nghuy.link/health`
with `api_live = true` in that root's tfvars and applies it.

## 8. Cost target and verification

USD/month, 730 h, Singapore. Rates pulled from the Cloud Billing Catalog API on
2026-12-01 (services Kubernetes Engine and Networking); the static IP and node
IP lines are still to be confirmed (plan Task 1).

| Item | ≈ $/mo |
|---|---:|
| GKE cluster management fee ($0.10/h, SKU "Autopilot Kubernetes Clusters"), offset by the free-tier credit ($74.40) | 0 |
| Autopilot `cashight-api` 0.25 vCPU at $0.000055/mCPU-h (= $0.0548/vCPU-h) → 10.04; 0.25 GiB at $0.006073/GiB-h → 1.11 | 11.15 |
| Global external ALB: forwarding-rule minimum ($0.025/h, covers up to 5 rules; the Gateway uses 2, HTTP and HTTPS) + data processing ($0.009/GiB in and out, Singapore) | 18.3–19 |
| Static external IP in use by the forwarding rule; external IPs on Autopilot nodes | 0–3.7 (verify) |
| Certificate Manager (first 100 certificates free) | 0 |
| Artifact Registry (0.5 GB free, then $0.10/GB) | 0–0.5 |
| Cloud Logging (50 GiB/project/month free) | 0 |
| Internet egress (API responses, a few GB) | < 1 |
| **Google subtotal** | **≈ 30–34** |
| AWS items that stay: Lambdas, SQS, DynamoDB, S3, CloudFront, Route 53, ECR | 2–5 |
| New AWS web app hosting: CloudFront distribution (inside the always-free 1 TB / 10 M requests), S3 bucket (a few MB), ACM certificate (free), Route 53 records (no new zone) | < 0.1 |
| **Total** | **≈ 32–39** |

Today v2 costs only its persistent AWS stores (≈ $2–5), with no API. GKE adds
≈ $30/month for an always-on API, against ≈ $187–193/month for re-applying v2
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
  `environment = v2-gke`) and confirm in AWS Cost Explorer that the EKS, NAT,
  ALB, Fargate and public IPv4 lines stay at zero.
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
   valid certificate before go-live.
4. `v2-gke-release.yaml` deploys a new digest end to end. A deliberately broken
   build (failing `/readyz`) is rolled back automatically and the job fails.
   CI's `kubectl auth can-i` checks pass for the Deployment, ConfigMaps,
   Gateway, HTTPRoutes and HealthCheckPolicy in `cashight`, and fail for any
   other namespace.
5. The smoke suite passes against `cashight-gcp.nghuy.link` and
   `api.cashight-gcp.nghuy.link` after go-live. Signing in at
   `https://cashight-gcp.nghuy.link` (Google and Cognito) returns to the app.
   Uploading the TPBank and VIB sample PDFs produces statements matching the
   expected values in `CLAUDE.md` (parsed by the Lambda workers). The summary
   routes answer 404 and the SPA shows no AI summary UI. v1 sign-in at
   `cashight.nghuy.link` still works, and a token minted by v1's `spa`
   client is rejected by the GKE API.
6. After phase B, `terraform plan` in `v2-workers` shows no changes, and no
   other root declares `aws_lambda_function` for the workers (tests in
   `v2-workers` and `v2-minimal`).
7. Within 5 minutes of go-live the `terraform/grafana` uptime check is green,
   and it stays green for the following 7 days.
8. After phase E, `aws eks list-clusters` is empty, and no NAT gateway, ALB,
   Elastic IP or VPC tagged `Environment = v2-minimal` remains.
9. `docs/v2-gke.md` covers prerequisites, apply, deploy, rollback, go-live,
   teardown, the security notes (cross-cloud trust, control-plane access) and
   the cost table with verified prices. `docs/v2-minimal.md`,
   `docs/v2-resources.md` and `CLAUDE.md`'s command table link to it.
10. `pnpm test`, `pnpm tsc --noEmit`, `pnpm lint`, `terraform fmt/validate/test`,
    kubeconform for the new overlay (with Gateway API CRD schemas) and the
    existing platform checks pass.
11. No change to v1 resources (the v1 root's plan shows no changes; its
    Cognito clients are untouched), and no change to
    `terraform/platform`'s planned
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
- **Sign-in:** `cashight-gcp.nghuy.link` signs in through its own public PKCE
  app client (no secret) whose only redirects are the two `cashight-gcp`
  URLs. v1's production `spa` client keeps only v1 redirects, as `main`'s
  security-hardening test requires. The GKE API accepts tokens from the
  dedicated client and the smoke client only, not from v1's `spa` client.
  The single-user allowlist (`ALLOWED_EMAIL`) is unchanged.
- **Control plane:** reachable only through the DNS-based endpoint, gated by
  IAM (`container.clusters.connect`); the IP-based endpoint is disabled (§4.2).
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
3. **After go-live:** merge `cashight-gke` back into `cashight-v2`, or
   keep `cashight-gke` as the v2 branch and retire `cashight-v2`?
