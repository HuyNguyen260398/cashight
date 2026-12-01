# Cashight v2 on GKE Autopilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the always-on v2 minimal API from EKS on Fargate (`cashight-v2-min`, ≈ $187–193/month) to a GKE Autopilot cluster (`cashight-v2-gke`, `asia-southeast1`) for ≈ $30–40/month, with no application code change, no data move, a zero-downtime DNS cutover, and the same release gate (rollout status, `/health` revision, smoke suite, automatic rollback).

**Architecture:** A new persistent Terraform root, `terraform/v2-gke`, holds both clouds' pieces for the new runtime. On the Google side: project services, a VPC-native network, the Autopilot cluster (release channel `REGULAR`, DNS-based control-plane endpoint), Artifact Registry, a global static IP, a Certificate Manager certificate (DNS-authorized in Route 53), and GitHub Workload Identity Federation. On the AWS side: an IAM OIDC provider for the GKE cluster issuer, the API role (permissions from a new shared module `terraform/modules/cashight_api_access`), and Route 53 records. A Kustomize overlay, `deploy/cashight/overlays/v2-gke`, runs the same `cashight-api` Deployment with a projected service account token for AWS STS and a GKE Gateway (`gke-l7-global-external-managed`) instead of an ALB Ingress. The worker Lambdas move, without being recreated, from `terraform/v2-minimal` into a new root `terraform/v2-workers`. `.github/workflows/v2-gke-release.yaml` builds into Artifact Registry and deploys with the existing gate scripts. Cutover moves the `api.cashight-v2.nghuy.link` record from the ALB to the static IP; v2 minimal is torn down after a 7-day soak.

**Tech Stack:** Terraform ≥ 1.11 (google `~> 7.0`, aws `~> 6.0`, kubernetes `~> 3.0`, `terraform test` with mock providers), GKE Autopilot, Gateway API (GKE Gateway controller), Certificate Manager, Artifact Registry, Workload Identity Federation (GitHub OIDC), AWS IAM OIDC federation + STS `AssumeRoleWithWebIdentity`, Lambda `nodejs22.x` arm64 (unchanged), Kustomize/kubectl, kubeconform (+ Gateway API CRD schemas), GitHub Actions (`google-github-actions/auth`, `get-gke-credentials`), Node 24, vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-cashight-v2-gke-design.md`. Prior art to copy patterns from: the v2 minimal plan (`docs/superpowers/plans/2026-11-09-cashight-v2-minimal.md`), `terraform/v2-minimal/*`, `deploy/cashight/overlays/v2-minimal/*`, `.github/workflows/v2-minimal-release.yaml`, `scripts/v2-minimal/*`.

## Global Constraints

- **v1 is untouched.** No change to `terraform/*.tf` (the v1 root), v1 workflows or any v1 resource.
- **The full ephemeral v2 is untouched in behaviour.** Do not edit `terraform/platform`, `terraform/modules/platform_cluster`, `deploy/platform` or `deploy/cashight/{base,overlays/v2}`. Allowed: `scripts/platform/bring-up.sh` (mutual-exclusion guard against GKE) and `.github/workflows/v2-release.yaml` (`V2_TARGET` gate, if its condition needs `gke`).
- **v2 minimal keeps working until Task 12.** Edits to `terraform/v2-minimal` are limited to: using `modules/cashight_api_access` (Task 2, plan must show no changes), `removed` blocks for the workers (Task 9) and the DNS record (Task 11). `v2-minimal-release.yaml` keeps working while `V2_TARGET=minimal`.
- **No application code change** unless Task 4 proves one is needed; then only in `backend/shared/` behind configuration, with tests, preserving v1/full v2/v2 minimal behaviour.
- **Branching:** branch from **`cashight-gke`**, PR into **`cashight-gke`** (spec §1.1). Never PR into `cashight-v2` or `main`. One feature branch per phase is fine (`feat/v2-gke-infra`, `feat/v2-gke-release`, `chore/v2-gke-cutover`). Merge `cashight-v2` forward into `cashight-gke` after any v2 fix.
- **Roots are applied from the workstation only.** CI runs `fmt`, `validate`, `test`, TFLint and Checkov, never `plan` or `apply`. State: bucket `cashight-tfstate`, keys `cashight/v2-gke/terraform.tfstate` and `cashight/v2-workers/terraform.tfstate`, KMS `alias/cashight-tfstate`, `use_lockfile = true`. Google auth on the workstation: `gcloud auth application-default login`.
- **Regions:** Google `asia-southeast1`; AWS `ap-southeast-1`.
- **Names:** GCP project `var.project_id` (proposed `cashight-v2`). Cluster `cashight-v2-gke`. VPC/subnet `cashight-v2-gke`. Artifact Registry repo `cashight`, image `cashight-backend`. Static IP `cashight-v2-gke-api`. Certificate map `cashight-v2-gke`, certificate `cashight-v2-gke-api`, DNS authorization `cashight-v2-gke-api`. WIF pool `github`, provider `cashight`. CI service account `cashight-v2-gke-ci`. AWS role `cashight-v2-gke-api`. Namespace `cashight`; Deployment/ServiceAccount/Service `cashight-api`; Gateway `cashight`; HTTPRoutes `cashight-api`, `https-redirect`. Lambdas unchanged: `cashight-v2-parser-worker`, `cashight-v2-invoice-parser-worker`, alias `live`.
- **Labels/tags:** Google labels `environment = v2-gke`, `project = cashight`, `managed-by = terraform`. AWS `default_tags`: `Environment = v2-gke`, `Project = cashight`, `ManagedBy = Terraform`.
- **Release channel `REGULAR`, never `EXTENDED`.** Asserted by `terraform test`.
- **No long-lived keys:** no `google_service_account_key`, no AWS access keys in the cluster or in GitHub.
- **Trust conditions are exact:** WIF accepts only `assertion.repository == 'HuyNguyen260398/cashight' && assertion.ref == 'refs/heads/cashight-gke'`. The AWS CI role `cashight-gke-github-ci` trusts only `repo:HuyNguyen260398/cashight:ref:refs/heads/cashight-gke`; the existing `cashight-v2-github-ci` role is not changed. The AWS role trusts only `sub = system:serviceaccount:cashight:cashight-api` and `aud = sts.amazonaws.com` on the GKE issuer.
- **Pod sizing:** `cashight-api` requests and limits `cpu: 250m`, `memory: 256Mi` (Autopilot ratio 1:1 is the minimum). amd64.
- **`V2_TARGET`** gains the value `gke`. Exactly one of `v2-release.yaml` (`full`), `v2-minimal-release.yaml` (`minimal`) and `v2-gke-release.yaml` (`gke`) deploys the image and SPA for a given value.
- PCI and AI-payload conventions in `CLAUDE.md` apply unchanged. AI summaries stay off (`AI_SUMMARY_ENABLED=false`, `NEXT_PUBLIC_ENABLE_AI_SUMMARY=false`).

## Review Focus

1. **The AWS role trusting more than one workload.** A trust policy missing the `:sub` condition, or using `StringLike` with a wildcard, lets any pod in the cluster (or any namespace) assume `cashight-v2-gke-api`. Expected: exactly `StringEquals` on `<issuer>:sub` and `<issuer>:aud`. Pinned in Task 3 (`terraform test`) and proven live in Task 4 (a pod with another ServiceAccount is denied).
2. **WIF accepting other branches or forks.** A provider without an attribute condition, or one on `repository_owner` only, lets any workflow in any repo of the owner, or any branch, push images and deploy. Expected: the exact condition in Global Constraints. Pinned in Task 6 (`terraform test`).
3. **DNS moved before the certificate is active.** With a load-balancer-authorized certificate, the hostname would serve TLS errors for up to an hour after cutover. Expected: DNS authorization, and `scripts/v2-gke/cutover.sh` refuses to set `api_dns_live = true` unless the certificate's state is `ACTIVE` and `curl --connect-to` to the static IP passes `/health`. Pinned in Task 11.
4. **Worker Lambdas destroyed during the ownership move.** Forgetting `removed { lifecycle { destroy = false } }`, or applying `v2-workers` before `v2-minimal` forgets them, deletes or duplicates functions. Expected: both plans show only imports/forgets, no create/destroy, and function ARNs are unchanged. Pinned in Task 9.
5. **Two workflows deploying to the same SPA bucket, or the same Lambdas.** Expected: with `V2_TARGET=gke` only `v2-gke-release.yaml` runs its jobs; with `minimal` only `v2-minimal-release.yaml`. Pinned in Task 8 (workflow tests on all three files).
6. **Losing the free-tier credit unnoticed.** A second Autopilot/zonal cluster on the billing account doubles the management fee. Expected: Task 0 records which clusters exist; `docs/v2-gke.md` and the cost table say the credit covers exactly one cluster per billing account. Pinned in Task 13 (billing check).

---

### Task 0: Prerequisites and Google Cloud bootstrap (workstation, manual)

**Files:**
- Create: `scripts/v2-gke/bootstrap-project.sh`
- Create: `terraform/v2-gke/terraform.tfvars.example`

**Interfaces:**
- Produces: a Google Cloud project with billing linked and the APIs Terraform needs to enable the rest; recorded values `project_id`, `billing_account`, and the list of existing GKE clusters on the billing account.

- [ ] **Step 1: Record the account state** (paste into the PR description, not into the repo):
  ```bash
  gcloud auth list
  gcloud config list
  gcloud projects list --format="table(projectId,name,projectNumber)"
  gcloud billing accounts list
  gcloud container clusters list --project=<each project on the billing account>
  ```
  Expected: you know the billing account ID and that **no other** zonal or Autopilot cluster uses it. If one does, stop and update spec §8 (cost +$73/month) before continuing.
- [ ] **Step 2: Write `scripts/v2-gke/bootstrap-project.sh <project-id> <billing-account>`.** It is idempotent: create the project if missing (`gcloud projects create`), link billing (`gcloud billing projects link`), enable `cloudresourcemanager.googleapis.com` and `serviceusage.googleapis.com` (Terraform enables the rest), and print `gcloud auth application-default login` + `gcloud auth application-default set-quota-project <project-id>` as next steps. `set -euo pipefail`, shellcheck-clean, no secrets printed.
- [ ] **Step 3: Run it.** Expected: `gcloud services list --enabled --project <id>` lists both APIs.
- [ ] **Step 4: Write `terraform.tfvars.example`** with `project_id`, `github_repository = "HuyNguyen260398/cashight"`, `api_dns_live = false`, `enable_budget = false`, `billing_account = ""`.
- [ ] **Step 5: Commit.** `git commit -m "chore(v2-gke): project bootstrap script and tfvars example"`

### Task 1: Prices recomputed before anything is billed

**Files:**
- Create: `docs/v2-gke.md` (sections 1 "Overview" and 10 "Cost" only; the rest in Task 13)

- [ ] **Step 1: Pull Singapore SKUs** for GKE Autopilot general-purpose Pod vCPU and memory, the cluster management fee, global forwarding rules, external IP in use by a forwarding rule, Certificate Manager, Artifact Registry storage, and premium-tier internet egress to Asia, from the Cloud Billing Catalog API (`gcloud billing` / `curl https://cloudbilling.googleapis.com/v1/services/<service>/skus` with an access token).
- [ ] **Step 2: Fill the cost table** in `docs/v2-gke.md` §10 next to spec §8's estimates, using 0.25 vCPU / 0.25 GiB for the pod and 730 h. **Stop line: if the Google subtotal exceeds $45/month, stop and report before Task 3.**
- [ ] **Step 3: Commit.** `git commit -m "docs(v2-gke): verified Singapore prices"`

### Task 2: Shared module `terraform/modules/cashight_api_access`

**Files:**
- Create: `terraform/modules/cashight_api_access/{main.tf,variables.tf,outputs.tf,versions.tf}`
- Create: `terraform/modules/cashight_api_access/tests/policy.tftest.hcl`
- Modify: `terraform/v2-minimal/api_role.tf` (use the module; delete the inline `local.api_statements` and `data.aws_iam_policy_document.api`)

**Interfaces:**
- Consumes: `table_arn`, `uploads_bucket_arn`, `statements_bucket_arn`, `cost_exports_bucket_arn`, `account_id`.
- Produces: `output "policy_json"` (the exact document `terraform/v2-minimal` renders today, statement order and SIDs unchanged) and `output "statement_sids"` (list, for tests).

- [ ] **Step 1: Write the failing test** `policy.tftest.hcl` with `command = plan` and dummy ARNs: `statement_sids` equals `["S3PutUploads","S3ReadDeleteStatements","DynamoDBAccess","CostExplorerRead","BillingRead","BillingViewRead","DynamoDBItems","PrivateCsvExports","S3WriteInvoiceUploads","S3ReadDeleteInvoices"]`; no statement contains `ssm:GetParameter` (no Gemini key).
- [ ] **Step 2: Run** `terraform -chdir=terraform/modules/cashight_api_access test`. Expected: FAIL (module missing).
- [ ] **Step 3: Move** the statement list from `terraform/v2-minimal/api_role.tf` into the module verbatim (keep the `#checkov:skip=CKV_AWS_356` comment on the policy document).
- [ ] **Step 4: Use it** in `terraform/v2-minimal/api_role.tf`: `module "api_access" { source = "../modules/cashight_api_access" ... }` and `policy = module.api_access.policy_json`.
- [ ] **Step 5: Verify no drift.** `terraform -chdir=terraform/v2-minimal test` passes, and on the workstation `terraform -chdir=terraform/v2-minimal plan` reports **No changes** (whitespace-only JSON differences count as changes; render with the same `aws_iam_policy_document` data source to avoid them).
- [ ] **Step 6: Commit.** `git commit -m "refactor(terraform): share the cashight API IAM statements"`

### Task 3: Root `terraform/v2-gke` — network, Autopilot cluster, registry, IP, certificate, AWS role

**Files:**
- Create: `terraform/v2-gke/{versions.tf,providers.tf,backend.tf,variables.tf,main.tf,network.tf,cluster.tf,registry.tf,edge.tf,aws_identity.tf,dns.tf,outputs.tf}`
- Create: `terraform/v2-gke/tests/v2_gke.tftest.hcl`
- Create: `terraform/v2-gke/{.tflint.hcl,.checkov.yml}` (copied from `terraform/v2-minimal`, Google rules added)
- Modify: `.github/workflows/tf-ci.yaml` (add a job for the root and one for the new module, copying the "v2 root - Format, Validate, Test & Lint" job; the Google provider needs no credentials for `validate`/`test` with mocks)

**Interfaces:**
- Consumes: `terraform/v2` remote state (`table_arn`, bucket ARNs), `modules/cashight_api_access`.
- Produces outputs: `project_id`, `cluster_name`, `cluster_location`, `cluster_issuer_url`, `static_ip_address`, `static_ip_name`, `certificate_map_name`, `artifact_repository` (`asia-southeast1-docker.pkg.dev/<project>/cashight`), `api_role_arn`, `api_dns_live`.

Key resource shapes (the builder fills the rest):

```hcl
# cluster.tf
resource "google_container_cluster" "this" {
  name             = "cashight-v2-gke"
  location         = var.region            # asia-southeast1; Autopilot is regional
  enable_autopilot = true
  network          = google_compute_network.this.id
  subnetwork       = google_compute_subnetwork.this.id
  ip_allocation_policy {
    cluster_secondary_range_name  = "pods"
    services_secondary_range_name = "services"
  }
  release_channel { channel = "REGULAR" }
  gateway_api_config { channel = "CHANNEL_STANDARD" }
  control_plane_endpoints_config {
    dns_endpoint_config { allow_external_traffic = true }
  }
  resource_labels     = local.labels
  deletion_protection = var.deletion_protection   # default true
}

locals {
  # GKE's OIDC issuer for service account tokens (spec §3).
  cluster_issuer_url = "https://container.googleapis.com/v1/projects/${var.project_id}/locations/${var.region}/clusters/${google_container_cluster.this.name}"
}

# aws_identity.tf
resource "aws_iam_openid_connect_provider" "gke" {
  url            = local.cluster_issuer_url
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "api_assume_role" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.gke.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "${trimprefix(local.cluster_issuer_url, "https://")}:sub"
      values   = ["system:serviceaccount:cashight:cashight-api"]
    }
    condition {
      test     = "StringEquals"
      variable = "${trimprefix(local.cluster_issuer_url, "https://")}:aud"
      values   = ["sts.amazonaws.com"]
    }
  }
}

# edge.tf
resource "google_compute_global_address" "api" { name = "cashight-v2-gke-api" }

resource "google_certificate_manager_dns_authorization" "api" {
  name   = "cashight-v2-gke-api"
  domain = local.api_hostname
}

resource "google_certificate_manager_certificate" "api" {
  name = "cashight-v2-gke-api"
  managed {
    domains            = [local.api_hostname]
    dns_authorizations = [google_certificate_manager_dns_authorization.api.id]
  }
}

resource "google_certificate_manager_certificate_map" "api" { name = "cashight-v2-gke" }

resource "google_certificate_manager_certificate_map_entry" "api" {
  name         = "cashight-v2-gke-api"
  map          = google_certificate_manager_certificate_map.api.name
  hostname     = local.api_hostname
  certificates = [google_certificate_manager_certificate.api.id]
}

# dns.tf: the authorization CNAME always; the API A record only when live.
resource "aws_route53_record" "cert_authorization" {
  zone_id = data.aws_route53_zone.nghuy_link.zone_id
  name    = google_certificate_manager_dns_authorization.api.dns_resource_record[0].name
  type    = google_certificate_manager_dns_authorization.api.dns_resource_record[0].type
  ttl     = 300
  records = [google_certificate_manager_dns_authorization.api.dns_resource_record[0].data]
}
# aws_route53_record.api (A, TTL 60 → static IP) is added in Task 11 behind var.api_dns_live.
```

- [ ] **Step 1: Write the failing tests** `tests/v2_gke.tftest.hcl` (mock `google`, `aws`, `kubernetes`; `override_data` for the remote state):
  - exactly one `google_container_cluster`, `enable_autopilot == true`, `release_channel[0].channel == "REGULAR"`;
  - a `run` with `release_channel = "EXTENDED"` (variable) is rejected by validation (`expect_failures = [var.release_channel]`);
  - no `google_container_node_pool`, `google_compute_router_nat`, `google_compute_router` or `google_service_account_key` resources exist in the configuration (`terraform/v2-minimal/tests/v2_minimal.tftest.hcl` asserts the same kind of absence through module outputs such as `managed_node_group_count == 0` and `length(nat_gateway_ids) == 1`; expose equivalent counts as outputs here);
  - the assume-role document has exactly two conditions, both `StringEquals`, with the `sub` and `aud` values above;
  - `aws_route53_record.api` has count 0 when `api_dns_live = false`;
  - the IAM policy attached to the role equals `module.api_access.policy_json`.
- [ ] **Step 2: Run** `terraform -chdir=terraform/v2-gke init -backend=false && terraform -chdir=terraform/v2-gke test`. Expected: FAIL.
- [ ] **Step 3: Implement** the files. Guard as in minimal: a `terraform_data` precondition that fails if the EKS cluster `cashight-v2` (full platform) exists (`data "aws_eks_clusters" "all"`). Enable project services with `google_project_service` (`for_each`, `disable_on_destroy = false`). Subnet `10.20.0.0/20`, secondary ranges `pods 10.24.0.0/14`, `services 10.28.0.0/20`. Artifact Registry with `cleanup_policies` (keep 10 most recent; delete untagged older than 14 days).
- [ ] **Step 4: Run the tests, `fmt`, `validate`, TFLint, Checkov.** Expected: PASS (document each Checkov skip inline with its reason, as the other roots do).
- [ ] **Step 5: Commit.** `git commit -m "feat(v2-gke): Autopilot cluster, edge, registry and cross-cloud API role"`

### Task 4: Apply phase 1 and prove cross-cloud identity (workstation, live) — gate

**Files:**
- Create: `scripts/v2-gke/apply.sh` (init + plan + apply of `terraform/v2-gke`, printing outputs; same shape as `scripts/v2-minimal/apply.sh`)
- Create: `scripts/v2-gke/prove-identity.sh`

**Interfaces:**
- Consumes: Task 3 outputs.
- Produces: evidence that a pod using `cashight/cashight-api` gets `assumed-role/cashight-v2-gke-api/...` and a pod using any other ServiceAccount is denied.

- [ ] **Step 1: Apply** with `api_dns_live = false`. Expected: cluster `RUNNING`; `gcloud certificate-manager certificates describe cashight-v2-gke-api --format='value(managed.state)'` reaches `ACTIVE` (can take up to ~30 min after the CNAME exists).
- [ ] **Step 2: Write `prove-identity.sh`.** It creates (in `cashight`) a short-lived Pod using the `cashight-api` ServiceAccount (created by `kubectl` here if Task 5 has not run yet), image `public.ecr.aws/aws-cli/aws-cli:latest`, the projected token volume and env from spec §4.3, command `aws sts get-caller-identity --query Arn --output text`; waits for completion; prints the ARN; then repeats with ServiceAccount `default` and expects `AccessDenied`. Cleans up both Pods.
- [ ] **Step 3: Run it.** Expected: first ARN matches `arn:aws:sts::<account>:assumed-role/cashight-v2-gke-api/…`; second fails with `AccessDenied`. **If the first call fails** (issuer not reachable by AWS, thumbprint, or audience), stop: record the error in the PR, fix in `aws_identity.tf`, and do not start Task 5. A fallback is to exchange a Google-signed ID token (metadata server, audience `sts.amazonaws.com`) against an IAM OIDC provider for `accounts.google.com`, which needs a token-refresh sidecar; it changes spec §4.3 and needs the user's approval.
- [ ] **Step 4: Commit.** `git commit -m "feat(v2-gke): apply script and cross-cloud identity proof"`

### Task 5: In-cluster bootstrap and CI identity

**Files:**
- Create: `terraform/v2-gke/{kubernetes.tf,ci_identity.tf,aws_ci_role.tf}`
- Modify: `terraform/v2-gke/tests/v2_gke.tftest.hcl`, `terraform/v2-gke/outputs.tf`
- Modify: `terraform/v2-gke/providers.tf` (kubernetes provider from `google_container_cluster` endpoint + `data.google_client_config` token)

**Interfaces:**
- Produces outputs: `ci_service_account_email`, `wif_provider_name` (`projects/<number>/locations/global/workloadIdentityPools/github/providers/cashight`), `aws_ci_role_arn` (`cashight-gke-github-ci`).

```hcl
# ci_identity.tf
resource "google_iam_workload_identity_pool_provider" "cashight" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "cashight"
  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.repository" = "assertion.repository"
    "attribute.ref"        = "assertion.ref"
  }
  attribute_condition = "assertion.repository == '${var.github_repository}' && assertion.ref == 'refs/heads/cashight-gke'"
  oidc { issuer_uri = "https://token.actions.githubusercontent.com" }
}
```

- [ ] **Step 1: Write the failing tests:** the provider's `attribute_condition` equals exactly the string in Global Constraints; the CI service account's `roles/iam.workloadIdentityUser` binding member is `principalSet://iam.googleapis.com/<pool>/attribute.repository/HuyNguyen260398/cashight` (not `*`); Artifact Registry `writer` is bound on the repository (not the project); the project-level binding for the CI SA is `roles/container.clusterViewer` only; a `kubernetes_role_binding_v1` in `cashight` binds ClusterRole `edit` to the CI SA email; the `LimitRange` defaults are `250m`/`256Mi`; the AWS role `cashight-gke-github-ci` trusts the existing GitHub OIDC provider with `StringEquals` on `token.actions.githubusercontent.com:sub` = `repo:HuyNguyen260398/cashight:ref:refs/heads/cashight-gke` and `:aud` = `sts.amazonaws.com`, and its policy SIDs are exactly `SpaDeploy`, `SpaInvalidate`, `ReadSmokeClientSecret`, `DeployGkeWorkers` (no `ecr:*`, no `eks:*`).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** `kubernetes.tf` (Namespace `cashight`, `LimitRange cashight-defaults`, `RoleBinding cashight-ci-edit`), `ci_identity.tf` (pool `github`, provider above, SA `cashight-v2-gke-ci`, bindings) and `aws_ci_role.tf` (copy the four statements from `terraform/v2/ci.tf`'s `cashight-v2-ci` policy — `SpaDeploy`, `SpaInvalidate`, `ReadSmokeClientSecret`, and `DeployMinimalWorkers` renamed `DeployGkeWorkers` — reading ARNs from `terraform/v2` remote state; reference the GitHub OIDC provider with a data source as `terraform/v2/ci.tf` does). `terraform/v2/ci.tf` is not edited.
- [ ] **Step 4: Run tests and linters.** Expected: PASS.
- [ ] **Step 5: Apply** (workstation). Set repository variables (`gh variable set`): `GKE_PROJECT_ID`, `GKE_WIF_PROVIDER`, `GKE_CI_SERVICE_ACCOUNT`, `GKE_ARTIFACT_REPOSITORY`, `GKE_AWS_CI_ROLE_ARN`. None of them is secret.
- [ ] **Step 6: Commit.** `git commit -m "feat(v2-gke): namespace bootstrap and keyless CI identity"`

### Task 6: Overlay `deploy/cashight/overlays/v2-gke`

**Files:**
- Create: `deploy/cashight/overlays/v2-gke/{kustomization.yaml,serviceaccount.yaml,env.yaml,deployment.yaml,service.yaml,gateway.yaml,httproute.yaml,healthcheckpolicy.yaml}`
- Create: `scripts/platform/check-gke-manifests.sh` (modelled on `check-minimal-manifests.sh`; unlike that overlay this one has CRDs, so kubeconform gets `-schema-location default` plus the Gateway API and GKE `HealthCheckPolicy` schemas from the datreeio CRDs-catalog, vendored or pinned by commit)
- Create: `scripts/v2-gke/check-overlay.sh` (compares overlay values with `terraform output -json` of `terraform/v2` and `terraform/v2-gke`, like `scripts/v2-minimal/check-overlay.sh`)
- Modify: `.github/workflows/platform-ci.yaml` (run `check-gke-manifests.sh`)

**Interfaces:**
- Consumes: `api_role_arn`, `static_ip_name`, `certificate_map_name`, `artifact_repository`.
- Produces: an overlay `kubectl apply -k` can apply with CI's namespace-scoped rights.

Deployment additions over `overlays/v2-minimal/deployment.yaml`:

```yaml
    spec:
      serviceAccountName: cashight-api
      automountServiceAccountToken: false
      nodeSelector:
        kubernetes.io/arch: amd64
      containers:
        - name: app
          env:
            - name: AWS_ROLE_ARN
              value: arn:aws:iam::010382427026:role/cashight-v2-gke-api   # terraform -chdir=terraform/v2-gke output -raw api_role_arn
            - name: AWS_WEB_IDENTITY_TOKEN_FILE
              value: /var/run/secrets/aws-iam-token/serviceaccount/token
            - name: AWS_REGION
              value: ap-southeast-1
            - name: AWS_STS_REGIONAL_ENDPOINTS
              value: regional
          volumeMounts:
            - name: aws-iam-token
              mountPath: /var/run/secrets/aws-iam-token/serviceaccount
              readOnly: true
      volumes:
        - name: aws-iam-token
          projected:
            sources:
              - serviceAccountToken:
                  audience: sts.amazonaws.com
                  expirationSeconds: 3600
                  path: token
```

Gateway:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: cashight
  annotations:
    networking.gke.io/certmap: cashight-v2-gke
spec:
  gatewayClassName: gke-l7-global-external-managed
  addresses:
    - type: NamedAddress
      value: cashight-v2-gke-api
  listeners:
    - name: http
      protocol: HTTP
      port: 80
    - name: https
      protocol: HTTPS
      port: 443
```

- [ ] **Step 1: Write the failing check** `check-gke-manifests.sh`: renders `kustomize build`; asserts exactly one Deployment with 1 replica, `maxUnavailable: 0`, the `POD_TEMPLATE_HASH` Downward-API env, the four AWS env vars, a projected token with audience `sts.amazonaws.com`, requests == limits == `250m`/`256Mi`, `automountServiceAccountToken: false`; no `Ingress`, no `eks.amazonaws.com/role-arn` annotation, no `GEMINI_PARAM` key, `AI_SUMMARY_ENABLED: "false"`; the Gateway class `gke-l7-global-external-managed` with the certmap annotation; one HTTPRoute on `https` to `cashight-api:8080` for `api.cashight-v2.nghuy.link`, one on `http` with a 301 `RequestRedirect` to `https`; a `HealthCheckPolicy` with path `/readyz`; kubeconform passes with the Gateway API schemas.
- [ ] **Step 2: Run** `bash scripts/platform/check-gke-manifests.sh`. Expected: FAIL (overlay missing).
- [ ] **Step 3: Implement** the overlay. Copy `overlays/v2-minimal/{env,service}.yaml` unchanged except comments; set `cloud.google.com/neg: '{"ingress": true}'` on the Service; image name `asia-southeast1-docker.pkg.dev/<project>/cashight/cashight-backend` with a placeholder digest.
- [ ] **Step 4: Run the check and `scripts/v2-gke/check-overlay.sh`** (the latter on the workstation against live outputs). Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(deploy): v2-gke overlay with Gateway and AWS web-identity token"`

### Task 7: Operator scripts for GKE

**Files:**
- Create: `scripts/v2-gke/{api-endpoint.sh,teardown.sh}` and tests in `scripts/__tests__/v2-gke-scripts.test.ts` (stub `kubectl`/`dig`/`gcloud` on `PATH`, following `scripts/__tests__/v2-minimal-scripts.test.ts`)
- Modify: `scripts/platform/bring-up.sh` (refuse while `terraform/v2-gke` reports `api_dns_live = true`)

**Interfaces:**
- `api-endpoint.sh <api-host>`: waits up to 10 min for `kubectl get gateway cashight -n cashight -o jsonpath='{.status.addresses[0].value}'`; prints nothing if `<api-host>` resolves to that IP, else prints `<api-host>:443:<ip>` (the format `SMOKE_API_CONNECT_TO` and `wait-revision.sh` accept today); exit 1 if the Gateway never gets an address.
- `teardown.sh "destroy cashight-v2-gke"`: refuses without the exact phrase; refuses while `api_dns_live = true`; sets `deletion_protection = false`, applies, then destroys `terraform/v2-gke`. Leaves `terraform/v2`, `terraform/v2-workers` and the Google project.

- [ ] **Step 1: Write the failing tests** for both scripts (address present + resolves → empty; address present + not resolving → connect-to string; no address → exit 1; teardown without phrase → exit 1; teardown while live → exit 1).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** `set -euo pipefail`, shellcheck-clean.
- [ ] **Step 4: Run tests and `shellcheck`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(v2-gke): endpoint discovery, teardown and bring-up guard"`

### Task 8: Release workflow `v2-gke-release.yaml`

**Files:**
- Create: `.github/workflows/v2-gke-release.yaml`
- Modify: `.github/workflows/v2-minimal-release.yaml` (its job conditions stay `vars.V2_TARGET == 'minimal'`; only comments change), `.github/workflows/v2-release.yaml` (treat `gke` like `minimal`: skip)
- Create: `scripts/__tests__/v2-gke-release.test.ts` (modelled on `v2-minimal-release.test.ts`); Modify: `scripts/__tests__/v2-minimal-release.test.ts` and `scripts/__tests__/v2-release-workflow.test.ts` so the three files are tested against the same `V2_TARGET` table

**Interfaces:**
- Trigger: push to `cashight-gke` on the same paths as `v2-minimal-release.yaml` plus `deploy/cashight/overlays/v2-gke/**` and `scripts/v2-gke/**`; `workflow_dispatch` with input `skip_spa` (boolean, default `false`).
- Jobs run only if `vars.V2_TARGET == 'gke'` **or** the run is a `workflow_dispatch` (phase A deploys beside v2 minimal before the variable flips). The SPA job additionally requires `vars.V2_TARGET == 'gke' && !inputs.skip_spa`.
- No job sets `environment:`. Permissions `id-token: write`, `contents: read`.

Steps (the deploy job), in order:
1. `google-github-actions/auth@v2` with `workload_identity_provider: ${{ vars.GKE_WIF_PROVIDER }}`, `service_account: ${{ vars.GKE_CI_SERVICE_ACCOUNT }}`.
2. Image job: `gcloud auth configure-docker asia-southeast1-docker.pkg.dev`; build amd64 with the existing Dockerfile; push `${GKE_ARTIFACT_REPOSITORY}/cashight-backend:<sha>-amd64`; resolve the digest.
3. `aws-actions/configure-aws-credentials@v6` with `vars.GKE_AWS_CI_ROLE_ARN` (Task 5); `pnpm build:lambdas`.
4. `google-github-actions/get-gke-credentials@v2` with `cluster_name: cashight-v2-gke`, `location: asia-southeast1`, `use_dns_based_endpoint: true`.
5. `scripts/v2-minimal/record-revision.sh`, `scripts/v2-workers/deploy-workers.sh` (Task 9; until then `scripts/v2-minimal/deploy-workers.sh`), `scripts/platform/pin-image.sh` with the Artifact Registry name, `scripts/v2-minimal/version-release.sh`, `kubectl apply -k deploy/cashight/overlays/v2-gke`, `kubectl rollout status deployment/cashight-api -n cashight --timeout=5m`.
6. `scripts/v2-gke/api-endpoint.sh api.cashight-v2.nghuy.link` → `connect_to`; `scripts/v2-minimal/wait-revision.sh` with it; mint the smoke token; `node scripts/smoke-serverless.mjs` with `SMOKE_EXPECT_AI_SUMMARY_DISABLED=true` and `SMOKE_API_CONNECT_TO`.
7. `scripts/v2-minimal/prune-config.sh` (continue-on-error).
8. On failure: `scripts/v2-minimal/rollback.sh` (it fails the job).

- [ ] **Step 1: Write the failing workflow tests:** for `V2_TARGET` ∈ {`full`, `minimal`, `gke`, unset}, exactly one of the three workflows has runnable deploy and SPA jobs on push; `v2-gke-release.yaml` has no `environment:` key, uses only pinned action SHAs (match the repo's pinning style), and never references `secrets.*` for cloud credentials.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the workflow by copying `v2-minimal-release.yaml` and applying the steps above. Keep the job summary lines for digest and cluster.
- [ ] **Step 4: Run tests and `actionlint`.** Expected: PASS.
- [ ] **Step 5: Phase A live run:** with `V2_TARGET=minimal` still set, run `workflow_dispatch` with `skip_spa=true`. Expected: green; `/health` through `--connect-to` the static IP reports the new hash; smoke passes; nothing changes for users.
- [ ] **Step 6: Rollback drill:** push a commit on a throwaway branch merged into `cashight-gke` that makes `isReady` return false (as minimal's acceptance did), dispatch the workflow. Expected: `rollout status` times out, `rollback.sh` restores the recorded revision and the Lambda aliases, the job fails, `/health` keeps serving the previous hash. Revert and dispatch again: green.
- [ ] **Step 7: Commit.** `git commit -m "ci(v2-gke): release workflow with health gate and rollback"`

### Task 9: Move the worker Lambdas to `terraform/v2-workers` (no recreate)

**Files:**
- Create: `terraform/v2-workers/{versions.tf,providers.tf,backend.tf,main.tf,workers.tf,imports.tf,outputs.tf}`, `terraform/v2-workers/tests/workers.tftest.hcl`
- Modify: `terraform/v2-minimal/workers.tf` (delete resources) and create `terraform/v2-minimal/removed.tf`
- Create: `scripts/v2-workers/deploy-workers.sh` (moved); `scripts/v2-minimal/deploy-workers.sh` becomes `exec bash "$(dirname "$0")/../v2-workers/deploy-workers.sh" "$@"`
- Modify: `.github/workflows/tf-ci.yaml` (add a job for the root, copying the v2 root job)

**Interfaces:**
- `terraform/v2-workers` owns, with the same addresses and arguments as today (`terraform/v2-minimal/workers.tf`): for each of `parser_worker` and `invoice_parser_worker`, `aws_cloudwatch_log_group.<w>`, `aws_iam_role.<w>`, `aws_iam_role_policy.<w>`, `aws_lambda_function.<w>`, `aws_lambda_alias.<w>_live`, `aws_lambda_event_source_mapping.<w>`; plus the data sources `archive_file.worker_placeholder`, `aws_iam_policy_document.lambda_assume_role` and the two per-worker policy documents. The `locals` block (`workers`, `worker_statements`, the SSM parameter ARN) moves with them.
- Tags: `Environment = v2-workers`.

- [ ] **Step 1: Write the failing test** `workers.tftest.hcl`: two functions with names, memory, timeouts and reserved concurrency exactly as in `terraform/v2-minimal/workers.tf`; `lifecycle.ignore_changes` covers code and alias version; event source mappings have batch size 1 and the v2 queue ARNs.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** by moving the resource blocks verbatim; add `imports.tf` with one `import` block per resource instance (IDs: role names, log group names, function names, `function_name:live` for aliases, event source mapping UUIDs from `aws lambda list-event-source-mappings`).
- [ ] **Step 4: Add `removed.tf` in `terraform/v2-minimal`** with `removed { from = <address>  lifecycle { destroy = false } }` for every moved resource.
- [ ] **Step 5: Live, in this order:** `terraform -chdir=terraform/v2-minimal plan` shows only "will be removed from state" for the workers, no destroy → apply. Then `terraform -chdir=terraform/v2-workers plan` shows only imports → apply. Then both plans: **No changes**. `aws lambda get-alias --function-name cashight-v2-parser-worker --name live` returns the same version as before.
- [ ] **Step 6: Delete `imports.tf`** (imports are done) and commit. `git commit -m "refactor(terraform): worker Lambdas move to terraform/v2-workers"`

### Task 10: End-to-end check on GKE before cutover (live)

**Files:**
- Modify: `docs/v2-gke.md` (acceptance record table, first rows)

- [ ] **Step 1:** `kubectl get pods -n cashight` → exactly one `cashight-api`, `Running`, on an Autopilot node.
- [ ] **Step 2:** `kubectl get gateway cashight -n cashight` → `PROGRAMMED=True`, address = the static IP. Certificate `ACTIVE`.
- [ ] **Step 3:** `curl --connect-to api.cashight-v2.nghuy.link:443:<ip>:443 https://api.cashight-v2.nghuy.link/health` → `ok`, valid certificate chain; `http://…` → 301 to `https://`.
- [ ] **Step 4:** Smoke suite through `--connect-to` passes; summary routes answer 404.
- [ ] **Step 5:** Measure memory: `kubectl top pod -n cashight` and the container's `VmHWM` after a dashboard load through `--connect-to`. If peak RSS > 200 MiB, raise requests to keep the 1:1–1:6.5 ratio and record why.
- [ ] **Step 6:** Logs: Cloud Logging shows the API's JSON lines; spot-check that no line contains a PAN-shaped number or an `Authorization` header (`gcloud logging read 'resource.type="k8s_container" AND resource.labels.namespace_name="cashight"' --limit 200`).
- [ ] **Step 7: Commit** the acceptance rows. `git commit -m "docs(v2-gke): pre-cutover acceptance"`

### Task 11: Cutover (live)

**Files:**
- Create: `scripts/v2-gke/cutover.sh`
- Modify: `terraform/v2-gke/dns.tf` (add `aws_route53_record.api` behind `var.api_dns_live`, plus an `import` block for the existing A record), `terraform/v2-minimal/removed.tf` (add the DNS records)
- Modify: `terraform/v2-gke/tests/v2_gke.tftest.hcl`

**Interfaces:**
- `cutover.sh` refuses unless: certificate state `ACTIVE`; `api-endpoint.sh` returns a connect-to string whose `/health` answers `ok` over TLS; the latest `v2-gke-release.yaml` run on `cashight-gke` is green; `V2_TARGET` is `minimal` (not yet switched). Then: apply `v2-minimal` (forget the records), apply `v2-gke` with `api_dns_live=true` (import A, replace alias with `A 60 <static ip>`; delete AAAA), `gh variable set V2_TARGET --body gke`, poll `dig +short api.cashight-v2.nghuy.link` until it returns the static IP, then run the smoke suite without `--connect-to`.

- [ ] **Step 1: Write the failing tests:** `aws_route53_record.api` exists only when `api_dns_live = true`, type `A`, TTL 60, records = static IP; no AAAA record; `api_dns_live` output mirrors the variable.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Run `cutover.sh`.** Expected: DNS answers the static IP within ~60–120 s; smoke green through DNS; `terraform/grafana` uptime check shows no failure.
- [ ] **Step 6: Rollback rehearsal is not run in production.** It is documented in `docs/v2-gke.md` §5: set `api_dns_live=false`, re-adopt the alias records in `v2-minimal` (`import` + apply), `V2_TARGET=minimal`.
- [ ] **Step 7: Commit.** `git commit -m "feat(v2-gke): DNS cutover script and record ownership"`

### Task 12: Soak and decommission v2 minimal (live, after 7 days)

**Files:**
- Delete: `.github/workflows/v2-minimal-release.yaml` **on `cashight-v2`** (a one-file PR into `cashight-v2`; that is the branch whose pushes trigger it) and on `cashight-gke`
- Modify: `docs/v2-minimal.md` (banner: superseded by `docs/v2-gke.md`, with the decommission date), `CLAUDE.md` (command table row for v2 on GKE; v2-minimal row marked superseded)
- Keep (for a future re-apply): `terraform/v2-minimal`, `deploy/cashight/overlays/v2-minimal`, `scripts/v2-minimal/*` that `v2-gke-release.yaml` still calls (`record-revision.sh`, `version-release.sh`, `wait-revision.sh`, `prune-config.sh`, `rollback.sh`). *Builder's call: move those five to `scripts/release/` in a follow-up and update both references.*

- [ ] **Step 1: Soak checklist (7 days):** uptime check green; DLQs empty (except known test events); no 5xx bursts in Cloud Logging; Google billing shows the free-tier credit on the cluster fee.
- [ ] **Step 2: Tear down EKS:** `bash scripts/v2-minimal/teardown.sh "destroy cashight-v2-min"`. Its plan must show **no** Lambda, alias, event-source-mapping or Route 53 record destroys (they moved in Tasks 9 and 11). Expected after: `aws eks list-clusters` has no `cashight-v2-min`; no NAT gateway or ALB tagged `Environment = v2-minimal` remains.
- [ ] **Step 3: Remove the workflow and update docs.** Run `scripts/platform/check-deploy-paths.sh` and the workflow tests. Expected: PASS.
- [ ] **Step 4: Commit.** `git commit -m "chore(v2): decommission v2 minimal on EKS; v2 runs on GKE"`

### Task 13: Docs, budget and cost record

**Files:**
- Modify: `docs/v2-gke.md` (complete: overview, prerequisites, apply, deploy and gate, rollback, cutover, teardown, logs, security notes, cost, acceptance record), `docs/v2-resources.md` (link), `docs/diagrams/architecture-views.md` (add a GKE variant of view 1, or a note)
- Optional: `terraform/v2-gke/budget.tf` behind `enable_budget` (spec §12 question 2)

- [ ] **Step 1:** Write the remaining sections of `docs/v2-gke.md`, mirroring `docs/v2-minimal.md`'s structure. The security section states the cross-cloud trust (one issuer, one subject, one audience), the WIF condition, the public node IPs decision, and the DNS-based control-plane endpoint.
- [ ] **Step 2:** If approved, add the budget ($40/month, 50/90/100 % alerts on actual spend), test that it filters on the project, apply.
- [ ] **Step 3, ~7 days after decommission:** fill the "Actual run rate" column: Google Billing Reports (project, grouped by SKU) and AWS Cost Explorer (EKS, NAT, ELB, Fargate, public IPv4 at $0). Expected: Google ≤ $40, AWS v2 items ≈ $2–5.
- [ ] **Step 4:** `pnpm test`, `pnpm tsc --noEmit`, `pnpm lint`, `terraform fmt -check -recursive`, every root's `terraform test`, `bash scripts/platform/check-gke-manifests.sh`, the other platform checks. Expected: all PASS.
- [ ] **Step 5: Commit.** `git commit -m "docs(v2-gke): runbook, security notes and cost record"`

---

## Self-review against the spec

| Spec section | Task(s) |
|---|---|
| §3 constraints: cross-cloud identity proven first | 4 (gate) |
| §3 TLS before cutover (DNS authorization) | 3, 4, 11 |
| §4.2 root, cluster, registry, IP, certificate, AWS role, guard | 3 |
| §4.2 shared IAM module, v2-minimal no-op | 2 |
| §4.2 WIF, CI SA, namespace bootstrap, RBAC | 5 |
| §4.3 overlay (projected token, Gateway, HTTPRoutes, health check) | 6 |
| §4.4 logging | 10 (step 6) |
| §4.5 worker ownership move | 9 |
| §6 release workflow, `V2_TARGET=gke`, gate and rollback | 7, 8 |
| §7 phases A–E | 8 (A), 9 (B), 11 (C), 12 (D, E) |
| §8 prices before apply, run-rate after | 1, 13 |
| §9 acceptance 1–11 | 3, 4, 8, 9, 10, 11, 12, 13 |
| §12 open questions | 0 (project/billing), 13 (budget), 12 (soak length) |
