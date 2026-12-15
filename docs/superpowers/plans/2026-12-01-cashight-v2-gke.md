# Cashight v2 on GKE Autopilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring the v2 minimal app back as an always-on service under the new domain **`cashight-gcp.nghuy.link`** (web app on a new AWS CloudFront distribution) and **`api.cashight-gcp.nghuy.link`** (API on a GKE Autopilot cluster `cashight-v2-gke`, `asia-southeast1`, existing Google Cloud project `cashight`) for ≈ $30–40/month, with no application code change, with an AWS data plane of its own (starting empty; v2's data stays where it is), independent of the v2 stack, and with the same release gate as v2 minimal (rollout status, `/health` revision, smoke suite, automatic rollback). This is a **greenfield build**: v2 minimal on EKS was torn down on 2026-11-15, and there is no live v2 API, worker Lambda or API DNS record today (verified 2026-12-01, spec §1). `cashight-v2.nghuy.link` and every v2 resource, workflow and variable stay unchanged (spec §1.1, §4.9).

**Architecture:** A persistent data root, `terraform/v2-gke-data`, owns the stack's own AWS data plane: DynamoDB `cashight-gcp`, three `cashight-gcp-*` S3 buckets (CORS for `https://cashight-gcp.nghuy.link` only), and the two `cashight-gcp` parse queues with DLQs and the uploads notification; it is separate so that no cluster teardown can delete data. A second persistent root, `terraform/v2-gke`, holds both clouds' pieces for the runtime. On the Google side: project services, a VPC-native network, the Autopilot cluster (release channel `REGULAR`, DNS-based control-plane endpoint only), Artifact Registry, a global static IP, a Certificate Manager certificate (DNS-authorized in Route 53), and GitHub Workload Identity Federation. On the AWS side: an IAM OIDC provider for the GKE cluster issuer, the API role (permissions from a new shared module `terraform/modules/cashight_api_access`, on the `cashight-gcp` data ARNs), the web app hosting for `cashight-gcp.nghuy.link` (S3 bucket, CloudFront distribution, `us-east-1` ACM certificate) and Route 53 records; on go-live, a Cloud Monitoring uptime check. The root also owns a dedicated Cognito app client, `cashight-gcp-spa`, on the shared user pool (pool ID from v1's remote state), so v1's clients are never edited. It reads `terraform/v2-gke-data` and v1's state, never `terraform/v2`'s. A Kustomize overlay, `deploy/cashight/overlays/v2-gke`, runs the same `cashight-api` Deployment with a projected service account token for AWS STS and a GKE Gateway (`gke-l7-global-external-managed`) instead of an ALB Ingress. The worker Lambdas `cashight-gcp-parser-worker` and `cashight-gcp-invoice-parser-worker` are created, with v2 minimal's definitions, by a new root `terraform/v2-workers` on the `cashight-gcp` queues. `.github/workflows/v2-gke-release.yaml` runs on push to `cashight-gke` and on dispatch (no `V2_TARGET`), builds into Artifact Registry and deploys with the existing gate scripts. Go-live creates the `api.cashight-gcp.nghuy.link` A record (→ static IP) and the `cashight-gcp.nghuy.link` aliases (→ CloudFront), only after the API certificate is active, a release has passed the gate through the static IP, the web app is in its bucket, and the dedicated sign-in client and the data plane's CORS rules are in place.

**Tech Stack:** Terraform ≥ 1.11 (google `~> 7.0`, aws `~> 6.0`, kubernetes `~> 3.0`, `terraform test` with mock providers), GKE Autopilot, Gateway API (GKE Gateway controller), Certificate Manager, Artifact Registry, Workload Identity Federation (GitHub OIDC), AWS IAM OIDC federation + STS `AssumeRoleWithWebIdentity`, Lambda `nodejs22.x` arm64, Kustomize/kubectl, kubeconform (+ Gateway API CRD schemas), GitHub Actions (`google-github-actions/auth`, `get-gke-credentials`), Node 24, vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-cashight-v2-gke-design.md`. Prior art to copy patterns from: the v2 minimal plan (`docs/superpowers/plans/2026-11-09-cashight-v2-minimal.md`), `terraform/v2-minimal/*`, `deploy/cashight/overlays/v2-minimal/*`, `.github/workflows/v2-minimal-release.yaml`, `scripts/v2-minimal/*`.

## Verified state (2026-12-01, before Task 0)

Recorded from read-only `gcloud`/`aws`/`gh` calls; re-check anything older than a few days before applying.

| Item | State |
|---|---|
| Google project | `cashight` (number `407242879910`), billing linked, user is Owner. Holds only the `default` VPC and the default compute SA: no clusters, static IPs, Artifact Registry repos, WIF pools or user-managed SA keys. Enabled already: `compute`, `container`, `artifactregistry`, `iam`, `iamcredentials`, `logging`, `serviceusage` (and console defaults). |
| Billing account | Two projects: `cashight` and `feedzydev` (GKE API disabled there). **No GKE cluster on the account** → the free-tier credit is available. |
| Quotas | Regional `asia-southeast1`: CPUs 100, static/in-use IPs 8. Global: forwarding rules 15, static IPs 8, networks 1/5 used. |
| GKE `REGULAR` | default `1.36.4-gke.2377000` in `asia-southeast1`. |
| IAM | `roles/container.clusterViewer` includes `container.clusters.connect` (DNS endpoint access). |
| AWS | No EKS cluster. `cashight-v2-parser-worker` does not exist. No `api.cashight-v2.nghuy.link` A/AAAA (only an old ACM validation CNAME). `terraform/v2-minimal` state empty. GitHub OIDC provider exists. v2 table, buckets, queues and DLQs exist (not used by this plan). |
| `cashight-gcp` data names (2026-12-02) | No DynamoDB table `cashight-gcp`, no queue `cashight-gcp-parse`, no Lambda `cashight-gcp-parser-worker`, no bucket named `cashight-gcp*` in the account. Free to use. |
| Domain | `cashight-gcp.nghuy.link` and `api.cashight-gcp.nghuy.link`: no Route 53 records, no DNS answers, no ACM certificate. Free to use. |
| Cognito SPA client (live) | Callbacks `https://cashight.nghuy.link/auth/callback/` and the v1 CloudFront domain; logouts the same with `/signin/`. Matches `origin/main:terraform/cognito.tf` (the `localhost` URLs belong to a separate dev client). `origin/main:terraform/tests/security_hardening.tftest.hcl` (commit `50acba8`, 2026-11-28) asserts the production client has no `localhost` or `cashight-v2` redirects, so this migration does **not** edit it: `terraform/v2-gke` creates a dedicated client instead (decided with the user 2026-12-02). |
| GitHub | `V2_TARGET=full` (set 2026-11-15). v2's variable; this plan neither reads nor sets it. |
| Workstation | `gke-gcloud-auth-plugin` 0.5.21 installed; Application Default Credentials set (cloud-platform scope, quota project `cashight`), verified against the GKE API. **Cloud Resource Manager API is disabled** in `cashight` (Task 0 Step 5 enables it). Standalone `kustomize` missing (use `kubectl kustomize`). `terraform` 1.15.5, `kubectl`, `kubeconform`, `actionlint`, `shellcheck`, `gh`, `docker`, `aws` present. |
| Prices (Billing Catalog) | Autopilot Pod $0.000055/mCPU-h, $0.006073/GiB-h; cluster fee $0.10/h; global forwarding-rule minimum $0.025/h (additional $0.010/h); LB data processing $0.009/GiB (Singapore). |

## Global Constraints

- **v1 is untouched.** No change to `terraform/*.tf` (the v1 root), v1 workflows or any v1 resource, including v1's Cognito app clients (`spa`, `dev`, `smoke`). Sign-in for `cashight-gcp.nghuy.link` uses a dedicated public PKCE client, `cashight-gcp-spa`, that `terraform/v2-gke` creates on the shared user pool (Task 3); its only callback is `https://cashight-gcp.nghuy.link/auth/callback/` and its only logout `https://cashight-gcp.nghuy.link/signin/`. The GKE API accepts that client and the smoke client, not v1's `spa` client.
- **Domain:** the GKE stack uses only `cashight-gcp.nghuy.link` (web app) and `api.cashight-gcp.nghuy.link` (API). Nothing in this plan changes `cashight-v2.nghuy.link`, `api.cashight-v2.nghuy.link`, their certificates or `terraform/v2`'s CloudFront distribution.
- **v2 is untouched.** Do not edit `terraform/v2`, `terraform/platform`, `terraform/modules/platform_cluster`, `deploy/platform`, `deploy/cashight/{base,overlays/v2,overlays/v2-minimal}`, `scripts/platform/bring-up.sh`, v2's workflows (`v2-release.yaml`, `v2-minimal-release.yaml`) or the `V2_TARGET` variable. v2's lifecycle is out of scope.
- **v2 minimal stays as it is.** Its state is empty. The only edit to `terraform/v2-minimal` is using `modules/cashight_api_access` (Task 2, rendered JSON identical); its `workers.tf`, scripts and workflow are not changed. `v2-gke-release.yaml` reuses the release scripts in `scripts/v2-minimal/` unchanged.
- **Independent of v2.** The GKE roots are `terraform/v2-gke-data` (Task 2a), `terraform/v2-gke` (Tasks 3, 5, 11) and `terraform/v2-workers` (Task 8). None reads `terraform/v2` state: `terraform/v2-gke` reads `terraform/v2-gke-data` and v1's state (`cognito_user_pool_id`, key `cashight/terraform.tfstate`, as `terraform/v2/main.tf` does); `terraform/v2-workers` reads `terraform/v2-gke-data`. No GKE resource, manifest, script or workflow names a `cashight-v2` resource other than this stack's own `cashight-v2-gke*` names, and none reads or sets `V2_TARGET`. The only shared dependencies (spec §4.9): v1's Cognito user pool (the dedicated client is added; the smoke client is used), v1's SSM parameter `/cashight/prod/pdf-password` (read-only, parser worker), v1's table (read by the authorization seed, Task 2a), the Route 53 zone `nghuy.link.` (distinct records), the account-level GitHub OIDC provider (data source) and the AWS account.
- **Data survives every teardown.** `terraform/v2-gke-data` is a persistent root of its own: table deletion protection and point-in-time recovery, versioned statements bucket. `scripts/v2-gke/teardown.sh` never runs Terraform in it, and no script destroys it. It starts empty; nothing is migrated from v2.
- **No application code change** unless Task 4 proves one is needed; then only in `backend/shared/` behind configuration, with tests, preserving v1/full v2/v2 minimal behaviour.
- **Branching:** branch from **`cashight-gke`**, PR into **`cashight-gke`** (spec §1.1), with no exceptions. Never PR into `cashight-v2` or `main`. One feature branch per phase is fine (`feat/v2-gke-infra`, `feat/v2-gke-release`, `chore/v2-gke-go-live`).
- **Roots are applied from the workstation only.** CI runs `fmt`, `validate`, `test`, TFLint and Checkov, never `plan` or `apply`. State: bucket `cashight-tfstate`, keys `cashight/v2-gke-data/terraform.tfstate`, `cashight/v2-gke/terraform.tfstate` and `cashight/v2-workers/terraform.tfstate`, KMS `alias/cashight-tfstate`, `use_lockfile = true`. Google auth on the workstation: Application Default Credentials with quota project `cashight`.
- **Regions:** Google `asia-southeast1`; AWS `ap-southeast-1`.
- **Names:** GCP project `var.project_id` = **`cashight`** (existing; never created or deleted by this plan). Cluster `cashight-v2-gke`. VPC/subnet `cashight-v2-gke`. Artifact Registry repo `cashight`, image `cashight-backend`. Static IP `cashight-v2-gke-api`. Certificate map `cashight-v2-gke`, certificate `cashight-v2-gke-api`, DNS authorization `cashight-v2-gke-api`. WIF pool `github`, provider `cashight`. CI service account `cashight-v2-gke-ci`. AWS role `cashight-v2-gke-api`. Uptime check `cashight-gcp-api-health`. Namespace `cashight`; Deployment/ServiceAccount/Service `cashight-api`; Gateway `cashight`; HTTPRoutes `cashight-api`, `https-redirect`. Data: table `cashight-gcp`; buckets `cashight-gcp-uploads-<account>`, `cashight-gcp-statements-<account>`, `cashight-gcp-cost-exports-<account>`; queues `cashight-gcp-parse`, `cashight-gcp-parse-dlq`, `cashight-gcp-invoice-parse`, `cashight-gcp-invoice-parse-dlq`. Lambdas (and their roles) `cashight-gcp-parser-worker`, `cashight-gcp-invoice-parser-worker`, alias `live`. Web app: bucket `cashight-gcp-frontend-<account>`, response headers policy `cashight-gcp-frontend-security-headers`, origin access control and CloudFront function `cashight-gcp-*`, distribution alias `cashight-gcp.nghuy.link`.
- **Shared project hygiene:** `cashight` predates v2 and may hold the v1 Google OAuth client. Terraform never manages project-level IAM policy authoritatively (`google_project_iam_member` only, never `_policy`/`_binding`), enables services with `disable_on_destroy = false`, and leaves the `default` network alone. No script deletes the project.
- **Labels/tags:** Google labels `environment = v2-gke`, `project = cashight`, `managed-by = terraform`. AWS `default_tags`: `Environment = v2-gke` (`v2-gke-data` and `v2-workers` in those roots), `Project = cashight`, `ManagedBy = Terraform`.
- **Release channel `REGULAR`, never `EXTENDED`.** Asserted by `terraform test`.
- **Control plane:** DNS-based endpoint only; the IP-based endpoint is disabled (spec §4.2). Asserted by `terraform test`.
- **No long-lived keys:** no `google_service_account_key`, no AWS access keys in the cluster or in GitHub.
- **Trust conditions are exact:** WIF accepts only `assertion.repository == 'HuyNguyen260398/cashight' && assertion.ref == 'refs/heads/cashight-gke'`. The AWS CI role `cashight-gke-github-ci` trusts only `repo:HuyNguyen260398/cashight:ref:refs/heads/cashight-gke`; the existing `cashight-v2-github-ci` role is not changed. The AWS role trusts only `sub = system:serviceaccount:cashight:cashight-api` and `aud = sts.amazonaws.com` on the GKE issuer.
- **Pod sizing:** `cashight-api` requests and limits `cpu: 250m`, `memory: 256Mi` (Autopilot ratio 1:1 is the minimum). amd64.
- **No `V2_TARGET`.** `v2-gke-release.yaml` runs on push to `cashight-gke` and on `workflow_dispatch`, with no job condition on a repository variable; every run deploys image, workers, API and SPA.
- **One owner for the worker Lambdas:** `cashight-gcp-parser-worker` and `cashight-gcp-invoice-parser-worker` are declared only in `terraform/v2-workers` and deployed only by `v2-gke-release.yaml`.
- PCI and AI-payload conventions in `CLAUDE.md` apply unchanged. AI summaries stay off (`AI_SUMMARY_ENABLED=false`, `NEXT_PUBLIC_ENABLE_AI_SUMMARY=false`).

## Review Focus

1. **The AWS role trusting more than one workload.** A trust policy missing the `:sub` condition, or using `StringLike` with a wildcard, lets any pod in the cluster (or any namespace) assume `cashight-v2-gke-api`. Expected: exactly `StringEquals` on `<issuer>:sub` and `<issuer>:aud`. Pinned in Task 3 (`terraform test`) and proven live in Task 4 (a pod with another ServiceAccount is denied).
2. **WIF accepting other branches or forks.** A provider without an attribute condition, or one on `repository_owner` only, lets any workflow in any repo of the owner, or any branch, push images and deploy. Expected: the exact condition in Global Constraints. Pinned in Task 5 (`terraform test`).
3. **DNS created before everything behind it is ready.** Expected: DNS authorization, and `scripts/v2-gke/go-live.sh` refuses to set `dns_live = true` unless the API certificate is `ACTIVE`, `curl --connect-to` to the static IP passes `/health`, the last `v2-gke-release.yaml` run on `cashight-gke` is green, the web app's `index.html` is in the new bucket, the Cognito client lists both `cashight-gcp` URLs, and both `cashight-gcp` buckets' CORS rules allow the `cashight-gcp` origin. Pinned in Task 11.
4. **Two owners of the worker Lambdas.** The `cashight-gcp` functions declared in more than one root, or deployed by more than one workflow, would fight over code and aliases. Expected: the blocks exist only in `terraform/v2-workers`; only `v2-gke-release.yaml` calls `scripts/v2-workers/deploy-workers.sh`. Pinned in Tasks 8 and 9.
5. **The GKE workflow writing to the wrong SPA bucket or Lambdas.** Expected: the SPA job uses only `GKE_FRONTEND_BUCKET`/`GKE_CLOUDFRONT_DISTRIBUTION_ID` and the `cashight-gcp` origins, the workers step deploys only the `cashight-gcp` functions, and the GKE CI role can write only the new bucket and those functions. Pinned in Tasks 5 and 9.
6. **The dedicated sign-in client drifting from v1's or leaking redirects.** A copy of v1's `spa` client settings can miss PKCE-only flows, scopes, identity providers or refresh-token rotation, or gain a `localhost`/`cashight-v2` URL; the API could also keep accepting v1's `spa` client. Expected: Task 3's tests pin the client's flows, scopes, `generate_secret = false`, rotation, and both URL lists exactly; Task 6's check pins `COGNITO_CLIENT_IDS` to the dedicated and smoke clients only; the v1 root is never planned or applied.
7. **CI unable to apply the Gateway objects.** ClusterRole `edit` may not aggregate Gateway API / `HealthCheckPolicy` CRDs. Expected: an explicit Role, checked with `kubectl auth can-i --as`. Pinned in Task 5.
8. **Losing the free-tier credit unnoticed.** A second Autopilot/zonal cluster on the billing account doubles the management fee. Expected: the verified-state table above records none; `docs/v2-gke.md` and the cost table say the credit covers exactly one cluster per billing account. Pinned in Task 13 (billing check).
9. **Coupling to v2.** Anything that reads `terraform/v2` state, names a `cashight-v2` resource, or sets `V2_TARGET` would tie the GKE stack to v2's data or lifecycle. Expected: none. Checked by the data root's test and grep (Task 2a: no `cashight-v2` string), the per-root greps for `cashight/v2/terraform.tfstate` (Tasks 3, 8), the overlay check (Task 6: every `cashight-v2…` token is a `cashight-v2-gke*` name; `TABLE_NAME: cashight-gcp`), the workflow test (Task 9: no `V2_TARGET`), and the final sweep in Task 13 Step 4.

---

### Task 0: Workstation and Google Cloud prerequisites (manual)

**Files:**
- Create: `scripts/v2-gke/bootstrap-project.sh`
- Create: `terraform/v2-gke/terraform.tfvars.example`

**Interfaces:**
- Produces: a workstation that can reach project `cashight` with ADC and `kubectl`, and the project's bootstrap APIs enabled.

- [x] **Step 1: Workstation tools** (done 2026-12-01). `gcloud components install gke-gcloud-auth-plugin`, then `gcloud auth application-default login` (tick the cloud-platform consent box; `--no-browser` cannot be used through Claude Code's `!` prefix) and `gcloud auth application-default set-quota-project cashight`. Verified: token has the cloud-platform scope, quota project `cashight`, GKE API call succeeds.
- [x] **Step 2: Re-check the account state** (paste into the PR description, not into the repo): `gcloud billing projects list --billing-account=<id>` and `gcloud container clusters list --project=<each project with the GKE API on>`. Expected: still no cluster on the billing account. If one exists, stop and update spec §8 (cost +$73/month) before continuing.
- [x] **Step 3: Record what else lives in `cashight`.** (2026-12-09: yes.) In the console, APIs & Services → Credentials: note whether a v1 OAuth client exists (record yes/no in the PR, not the ID). This only confirms the project must never be deleted.
- [x] **Step 4: Write `scripts/v2-gke/bootstrap-project.sh <project-id> <billing-account>`.** Idempotent: if the project is missing it creates it (kept for re-use elsewhere); links billing only if `billingEnabled` is false; enables `cloudresourcemanager.googleapis.com` and `serviceusage.googleapis.com` (Terraform enables the rest); prints the ADC commands from Step 1. `set -euo pipefail`, shellcheck-clean, no secrets printed.
- [x] **Step 5: Run it** with `cashight`. Expected: no project created, no billing change; `cloudresourcemanager.googleapis.com` gets enabled (it is off today, and the Google provider needs it); `gcloud services list --enabled --project cashight` lists both APIs.
- [x] **Step 6: Write `terraform.tfvars.example`** with `project_id = "cashight"`, `github_repository = "HuyNguyen260398/cashight"`, `dns_live = false`, `enable_budget = false`, `billing_account = ""`. The real `terraform.tfvars` is gitignored (check `.gitignore` covers `terraform/v2-gke/terraform.tfvars`).
- [x] **Step 7: Commit.** `git commit -m "chore(v2-gke): project bootstrap script and tfvars example"`

### Task 1: Prices recorded before anything is billed

**Files:**
- Create: `docs/v2-gke.md` (sections 1 "Overview" and 10 "Cost" only; the rest in Task 13)

- [x] **Step 1: Record the rates already pulled** (verified-state table) and pull the remaining Singapore SKUs from the Cloud Billing Catalog API (`curl https://cloudbilling.googleapis.com/v1/services/<service>/skus` with `gcloud auth print-access-token`; Kubernetes Engine `CCD8-9BF1-090E`, Compute Engine `6F81-5844-456A`, Networking `E505-1604-58F8`): external IP in use by a forwarding rule, external IPs on Autopilot nodes (if billed), Certificate Manager, Artifact Registry storage, and premium-tier internet egress to Asia.
- [x] **Step 2: Fill the cost table** in `docs/v2-gke.md` §10 next to spec §8's figures, using 0.25 vCPU / 0.25 GiB for the pod and 730 h. **Stop line: if the Google subtotal exceeds $45/month, stop and report before Task 3.** (Known lines total ≈ $29.4; only the IP lines are open.)
- [x] **Step 3: Commit.** `git commit -m "docs(v2-gke): verified Singapore prices"`

### Task 2: Shared module `terraform/modules/cashight_api_access`

**Files:**
- Create: `terraform/modules/cashight_api_access/{main.tf,variables.tf,outputs.tf,versions.tf}`
- Create: `terraform/modules/cashight_api_access/tests/policy.tftest.hcl`
- Modify: `terraform/v2-minimal/api_role.tf` (use the module; delete the inline `local.api_statements` and `data.aws_iam_policy_document.api`)

**Interfaces:**
- Consumes: `table_arn`, `uploads_bucket_arn`, `statements_bucket_arn`, `cost_exports_bucket_arn`, `account_id`.
- Produces: `output "policy_json"` (the exact document `terraform/v2-minimal` renders today, statement order and SIDs unchanged) and `output "statement_sids"` (list, for tests).

- [x] **Step 1: Capture the current document.** On the workstation: `terraform -chdir=terraform/v2-minimal init` and `echo 'data.aws_iam_policy_document.api.json' | terraform -chdir=terraform/v2-minimal console > /tmp/api-policy-before.json` (the state is empty, but the data source renders from `terraform/v2` remote state). Do not commit the file.
- [x] **Step 2: Write the failing test** `policy.tftest.hcl` with `command = plan` and dummy ARNs: `statement_sids` equals `["S3PutUploads","S3ReadDeleteStatements","DynamoDBAccess","CostExplorerRead","BillingRead","BillingViewRead","DynamoDBItems","PrivateCsvExports","S3WriteInvoiceUploads","S3ReadDeleteInvoices"]`; no statement contains `ssm:GetParameter` (no Gemini key).
- [x] **Step 3: Run** `terraform -chdir=terraform/modules/cashight_api_access test`. Expected: FAIL (module missing).
- [x] **Step 4: Move** the statement list from `terraform/v2-minimal/api_role.tf` into the module verbatim (keep the `#checkov:skip=CKV_AWS_356` comment on the policy document).
- [x] **Step 5: Use it** in `terraform/v2-minimal/api_role.tf`: `module "api_access" { source = "../modules/cashight_api_access" ... }` and `policy = module.api_access.policy_json`.
- [x] **Step 6: Verify no drift.** `terraform -chdir=terraform/v2-minimal test` passes, and `echo 'module.api_access.policy_json' | terraform -chdir=terraform/v2-minimal console` is byte-identical to the Step 1 capture (`diff`). (`plan` is not a useful check: the state is empty, so it shows creates.)
- [x] **Step 7: Commit.** `git commit -m "refactor(terraform): share the cashight API IAM statements"`

### Task 2a: Data root `terraform/v2-gke-data`

The stack's own AWS data plane (spec §4.8), in a persistent root of its own so that no cluster teardown can delete it. It starts empty; nothing is migrated from v2. Must be applied before Task 3's root can plan (it reads this root's state).

**Files:**
- Create: `terraform/v2-gke-data/{versions.tf,providers.tf,backend.tf,main.tf,data.tf,outputs.tf}` (`data.tf` copied from `terraform/v2/data.tf` with every resource and safeguard kept and the `cashight-gcp` names; `main.tf` holds `data.aws_caller_identity`, `local.account_id` and `local.gcp_origin = "https://cashight-gcp.nghuy.link"`; `backend.tf` key `cashight/v2-gke-data/terraform.tfstate`; `providers.tf` the `aws` provider only, `ap-southeast-1`, `default_tags` with `Environment = v2-gke-data`)
- Create: `terraform/v2-gke-data/tests/data.tftest.hcl`
- Create: `terraform/v2-gke-data/{.tflint.hcl,.checkov.yml}` (copied from `terraform/v2`; keep each inline `#checkov:skip` with its reason)
- Modify: `.github/workflows/tf-ci.yaml` (a "v2-gke-data root - Format, Validate, Test & Lint" job, copying the "v2 root" job)

**Interfaces:**
- Produces outputs (same names as `terraform/v2`'s, so the shared IAM module and the worker blocks take them unchanged): `table_name`, `table_arn`, `uploads_bucket_name`, `uploads_bucket_arn`, `statements_bucket_name`, `statements_bucket_arn`, `cost_exports_bucket_name`, `cost_exports_bucket_arn`, `parse_queue_url`, `parse_queue_arn`, `invoice_parse_queue_url`, `invoice_parse_queue_arn`.
- Consumed by: Task 3 and Task 5 (`terraform/v2-gke`), Task 6 (overlay values), Task 8 (`terraform/v2-workers`).

- [x] **Step 1: Write the failing tests** `tests/data.tftest.hcl` (`mock_provider "aws"`, `command = plan`):
  - table `cashight-gcp`: `billing_mode == "PAY_PER_REQUEST"`, `deletion_protection_enabled == true`, `point_in_time_recovery[0].enabled == true`, TTL on `expiresAtEpoch`, SSE on;
  - buckets `cashight-gcp-uploads-<account>`, `cashight-gcp-statements-<account>`, `cashight-gcp-cost-exports-<account>` (account from the mocked `aws_caller_identity`): each has a public-access block with all four flags `true`, `BucketOwnerEnforced` ownership, AES256 SSE, and a bucket policy denying `aws:SecureTransport = false`; statements versioning `Enabled` with 90-day noncurrent expiry; uploads (`uploads/`) and cost exports (`exports/`) expire after 1 day; every bucket aborts incomplete multipart uploads after 1 day;
  - CORS: uploads `allowed_methods == ["PUT"]`, cost exports `["GET"]`, and both `allowed_origins == ["https://cashight-gcp.nghuy.link"]`;
  - queues `cashight-gcp-parse` and `cashight-gcp-invoice-parse`: `visibility_timeout_seconds == 360`, SSE, redrive to `cashight-gcp-parse-dlq` / `cashight-gcp-invoice-parse-dlq` with `maxReceiveCount == 3`; DLQs retain 14 days; each queue policy allows only `sqs:SendMessage` from `s3.amazonaws.com` with `aws:SourceArn` = the uploads bucket and `aws:SourceAccount` = the account;
  - the uploads notification has exactly two queue configurations: prefix `uploads/statements/` suffix `.pdf` → parse, prefix `uploads/aws-invoices/` suffix `.pdf` → invoice-parse.
- [x] **Step 2: Run** `terraform -chdir=terraform/v2-gke-data init -backend=false && terraform -chdir=terraform/v2-gke-data test`. Expected: FAIL (root missing).
- [x] **Step 3: Implement** by copying `terraform/v2/data.tf` and renaming: every `cashight-v2` becomes `cashight-gcp`, and both CORS rules use `[local.gcp_origin]`. Change nothing else (same lifecycle rules, policies, timeouts and `depends_on`).
- [x] **Step 4: Run tests, `fmt`, `validate`, TFLint, Checkov**, and `grep -rn 'cashight-v2' terraform/v2-gke-data`. Expected: PASS, and the grep prints nothing.
- [x] **Step 5: Commit.** `git commit -m "feat(terraform): own data plane for the GKE stack, terraform/v2-gke-data"`
- [x] **Step 6: Apply** (workstation). Confirm the names are free first: `aws dynamodb describe-table --table-name cashight-gcp` → `ResourceNotFoundException`; `aws sqs get-queue-url --queue-name cashight-gcp-parse` → `NonExistentQueue`; `aws s3api head-bucket --bucket cashight-gcp-uploads-<account>` → `404` (and the same for the other two buckets). Then `terraform -chdir=terraform/v2-gke-data init && terraform -chdir=terraform/v2-gke-data plan -out=tfplan`. Expected: `Plan: 30 to add, 0 to change, 0 to destroy.` (1 table; 7 statements, 7 uploads and 8 cost-exports bucket resources; 4 queues and 2 queue policies; 1 notification). Apply it. Verify:
  - `aws dynamodb describe-table --table-name cashight-gcp --query 'Table.DeletionProtectionEnabled'` → `true`; `aws dynamodb describe-continuous-backups --table-name cashight-gcp --query 'ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus'` → `ENABLED`;
  - `aws s3api get-bucket-cors --bucket cashight-gcp-uploads-<account>` and `--bucket cashight-gcp-cost-exports-<account>` each list only `https://cashight-gcp.nghuy.link`;
  - `aws s3api get-bucket-notification-configuration --bucket cashight-gcp-uploads-<account>` shows the two queue configurations;
  - a second `plan` shows **No changes**.
- [x] **Step 7: Seed the authorization records** (spec §4.8): `pnpm tsx scripts/v2/seed-authz.ts --source cashight --target cashight-gcp --dry-run`, then without `--dry-run`. Expected: counts only, with at least two records copied (the user and the smoke client); nothing is written to `cashight`. Re-run after any new first sign-in on v1.

### Task 3: Root `terraform/v2-gke` — network, Autopilot cluster, registry, IP, certificate, web app hosting, AWS role

**Files:**
- Create: `terraform/v2-gke/{versions.tf,providers.tf,backend.tf,variables.tf,main.tf,network.tf,cluster.tf,registry.tf,edge.tf,frontend.tf,cognito.tf,aws_identity.tf,dns.tf,outputs.tf}` (`cognito.tf`: the dedicated app client `cashight-gcp-spa` on the shared pool; `frontend.tf`: the web app hosting, copied from the frontend half of `terraform/v2/edge.tf` with `cashight-gcp` names; `providers.tf` adds `provider "aws" { alias = "us_east_1" }` for its ACM certificate)
- Create: `terraform/v2-gke/tests/v2_gke.tftest.hcl`
- Create: `terraform/v2-gke/{.tflint.hcl,.checkov.yml}` (copied from `terraform/v2-minimal`, Google rules added)
- Modify: `.github/workflows/tf-ci.yaml` (add a job for the root and one for the new module, copying the "v2 root - Format, Validate, Test & Lint" job; the Google provider needs no credentials for `validate`/`test` with mocks)

**Interfaces:**
- Consumes: `terraform/v2-gke-data` remote state (Task 2a: `table_arn`, the three bucket ARNs), v1 remote state (`cognito_user_pool_id`; key `cashight/terraform.tfstate`, read the way `terraform/v2/main.tf` reads it), `modules/cashight_api_access`. No `terraform/v2` state.
- Produces outputs: `project_id`, `cluster_name`, `cluster_location`, `cluster_dns_endpoint`, `cluster_issuer_url`, `static_ip_address`, `static_ip_name`, `certificate_map_name`, `artifact_repository` (`asia-southeast1-docker.pkg.dev/cashight/cashight`), `api_role_arn`, `app_hostname` (`cashight-gcp.nghuy.link`), `api_hostname` (`api.cashight-gcp.nghuy.link`), `frontend_bucket`, `cloudfront_distribution_id`, `cloudfront_domain_name`, `gcp_spa_client_id`, `cognito_user_pool_id` (pass-through from v1 state, for Task 6's check), `dns_live`.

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
  release_channel { channel = var.release_channel }   # "REGULAR"; validation rejects EXTENDED
  gateway_api_config { channel = "CHANNEL_STANDARD" }
  control_plane_endpoints_config {
    dns_endpoint_config { allow_external_traffic = true }
    ip_endpoints_config { enabled = false }           # no public control-plane IP (spec §4.2)
  }
  resource_labels     = local.labels
  deletion_protection = var.deletion_protection   # default true
}

locals {
  # GKE's OIDC issuer for service account tokens (spec §3).
  cluster_issuer_url   = "https://container.googleapis.com/v1/projects/${var.project_id}/locations/${var.region}/clusters/${google_container_cluster.this.name}"
  cluster_dns_endpoint = google_container_cluster.this.control_plane_endpoints_config[0].dns_endpoint_config[0].endpoint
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
# aws_route53_record.api (A, TTL 60 → static IP) and aws_route53_record.app (A + AAAA alias
# → the new distribution) are added in Task 11 behind var.dns_live.

# main.tf
locals {
  app_hostname = "cashight-gcp.nghuy.link"
  api_hostname = "api.cashight-gcp.nghuy.link"
}

# frontend.tf (excerpt): same shape as terraform/v2/edge.tf's frontend half.
resource "aws_acm_certificate" "frontend" {
  provider          = aws.us_east_1
  domain_name       = local.app_hostname
  validation_method = "DNS"
}
resource "aws_cloudfront_distribution" "frontend" {
  aliases             = [local.app_hostname]
  default_root_object = "index.html"
  price_class         = "PriceClass_200"
  # origin = the new bucket via OAC; SPA router function; security headers policy;
  # viewer_certificate = aws_acm_certificate_validation.frontend.certificate_arn
}
```

- [x] **Step 1: Write the failing tests** `tests/v2_gke.tftest.hcl` (mock `google`, `aws`, `kubernetes`; `override_data` for both remote states, with `cashight-gcp` ARNs for the data root):
  - exactly one `google_container_cluster`, `enable_autopilot == true`, `release_channel[0].channel == "REGULAR"`;
  - `control_plane_endpoints_config[0].ip_endpoints_config[0].enabled == false` and `dns_endpoint_config[0].allow_external_traffic == true`;
  - a `run` with `release_channel = "EXTENDED"` (variable) is rejected by validation (`expect_failures = [var.release_channel]`);
  - no `google_container_node_pool`, `google_compute_router_nat`, `google_compute_router`, `google_service_account_key`, `google_project_iam_policy` or `google_project_iam_binding` resources exist in the configuration (expose equivalent counts as outputs, as `terraform/v2-minimal/tests/v2_minimal.tftest.hcl` does with `managed_node_group_count == 0`);
  - every `google_project_service` has `disable_on_destroy == false`;
  - the assume-role document has exactly two conditions, both `StringEquals`, with the `sub` and `aud` values above;
  - `aws_route53_record.api` and `aws_route53_record.app` have count 0 when `dns_live = false`;
  - the Certificate Manager DNS authorization and certificate are for `api.cashight-gcp.nghuy.link`, and no resource in the root mentions `cashight-v2.nghuy.link`;
  - web app: the ACM certificate uses the `us_east_1` provider and is for `cashight-gcp.nghuy.link`; the distribution's only alias is `cashight-gcp.nghuy.link`, it uses OAC, the SPA router function and the security headers policy (HSTS with preload, `DENY` frames, `strict-origin` referrer, as in `terraform/v2/edge.tf`); the bucket blocks all public access, has SSE and versioning, and its policy allows `s3:GetObject` only to this distribution;
  - the IAM policy attached to the role equals `module.api_access.policy_json`, and every resource ARN in it is one of the overridden `cashight-gcp` ARNs;
  - sign-in client: exactly one `aws_cognito_user_pool_client` (`cashight-gcp-spa`) on the pool from remote state, `generate_secret == false`, `allowed_oauth_flows == ["code"]`, the same `allowed_oauth_scopes`, `supported_identity_providers`, token validities and `refresh_token_rotation` as v1's `spa` client (values copied from `origin/main:terraform/cognito.tf`), `callback_urls == ["https://cashight-gcp.nghuy.link/auth/callback/"]`, `logout_urls == ["https://cashight-gcp.nghuy.link/signin/"]`, and no URL containing `localhost` or `cashight-v2`.
- [x] **Step 2: Run** `terraform -chdir=terraform/v2-gke init -backend=false && terraform -chdir=terraform/v2-gke test`. Expected: FAIL.
- [x] **Step 3: Implement** the files. `main.tf` declares two `terraform_remote_state` data sources: `data` (key `cashight/v2-gke-data/terraform.tfstate`) and `v1` (key `cashight/terraform.tfstate`). Enable project services with `google_project_service` (`for_each`, `disable_on_destroy = false`; `container`, `compute`, `artifactregistry`, `certificatemanager`, `iam`, `iamcredentials`, `sts`, `logging`, `monitoring`, `billingbudgets`). Subnet `10.20.0.0/20` (no overlap with the `default` network's `10.148.0.0/20` in this region, though the VPCs are not peered), secondary ranges `pods 10.24.0.0/14`, `services 10.28.0.0/20`. Artifact Registry with `cleanup_policies` (keep 10 most recent; delete untagged older than 14 days).
- [x] **Step 4: Run the tests, `fmt`, `validate`, TFLint, Checkov**, and `grep -rn 'cashight/v2/terraform.tfstate' terraform/v2-gke`. Expected: PASS (document each Checkov skip inline with its reason, as the other roots do), and the grep prints nothing.
- [x] **Step 5: Commit.** `git commit -m "feat(v2-gke): Autopilot cluster, edge, registry and cross-cloud API role"`

### Task 4: Apply phase 1 and prove cross-cloud identity (workstation, live) — gate

**Files:**
- Create: `scripts/v2-gke/apply.sh` (init + plan + apply of `terraform/v2-gke`, printing outputs; same shape as `scripts/v2-minimal/apply.sh`; it never runs Terraform in `terraform/v2-gke-data`)
- Create: `scripts/v2-gke/prove-identity.sh`

**Interfaces:**
- Consumes: Task 3 outputs; `terraform/v2-gke-data` applied (Task 2a, Step 6).
- Produces: evidence that a pod using `cashight/cashight-api` gets `assumed-role/cashight-v2-gke-api/...` and a pod using any other ServiceAccount is denied.

- [x] **Step 1: Apply** with `dns_live = false`. Expected: cluster `RUNNING`; `gcloud certificate-manager certificates describe cashight-v2-gke-api --project cashight --format='value(managed.state)'` reaches `ACTIVE` (can take up to ~30 min after the CNAME exists); the `us-east-1` ACM certificate for `cashight-gcp.nghuy.link` is `ISSUED` and the distribution is `Deployed`; `dig +short cashight-gcp.nghuy.link api.cashight-gcp.nghuy.link` still answers nothing. **If the API rejects `ip_endpoints_config { enabled = false }`**, apply the spec §4.2 fallback (IP endpoint on, authorized networks = workstation IP only), adjust the Task 3 test, and record it in the PR.
- [x] **Step 2: Connect over the DNS endpoint.** `gcloud container clusters get-credentials cashight-v2-gke --location asia-southeast1 --project cashight --dns-endpoint`; `kubectl get ns`. Expected: works, and `gcloud container clusters describe cashight-v2-gke --location asia-southeast1 --project cashight --format='value(controlPlaneEndpointsConfig.ipEndpointsConfig.enabled)'` prints `False` (no public control-plane IP).
- [x] **Step 3: Write `prove-identity.sh`.** It creates (in `cashight`) a short-lived Pod using the `cashight-api` ServiceAccount (created by `kubectl` here if Task 5 has not run yet), image `public.ecr.aws/aws-cli/aws-cli:latest`, the projected token volume and env from spec §4.3, requests `250m`/`256Mi`, command `aws sts get-caller-identity --query Arn --output text`; waits for completion; prints the ARN; then repeats with ServiceAccount `default` and expects `AccessDenied`. Cleans up both Pods.
- [x] **Step 4: Run it.** Expected: first ARN matches `arn:aws:sts::<account>:assumed-role/cashight-v2-gke-api/…`; second fails with `AccessDenied`. **If the first call fails** (issuer not reachable by AWS, thumbprint, or audience), stop: record the error in the PR, fix in `aws_identity.tf`, and do not start Task 5. A fallback is to exchange a Google-signed ID token (metadata server, audience `sts.amazonaws.com`) against an IAM OIDC provider for `accounts.google.com`, which needs a token-refresh sidecar; it changes spec §4.3 and needs the user's approval.
- [x] **Step 5: Commit.** `git commit -m "feat(v2-gke): apply script and cross-cloud identity proof"`

### Task 5: In-cluster bootstrap and CI identity

**Files:**
- Create: `terraform/v2-gke/{kubernetes.tf,ci_identity.tf,aws_ci_role.tf}`
- Modify: `terraform/v2-gke/tests/v2_gke.tftest.hcl`, `terraform/v2-gke/outputs.tf`
- Modify: `terraform/v2-gke/providers.tf` (kubernetes provider `host = "https://${local.cluster_dns_endpoint}"`, `token = data.google_client_config.this.access_token`, no `cluster_ca_certificate`: the DNS endpoint presents a publicly trusted certificate)

**Interfaces:**
- Produces outputs: `ci_service_account_email`, `wif_provider_name` (`projects/407242879910/locations/global/workloadIdentityPools/github/providers/cashight`), `aws_ci_role_arn` (`cashight-gke-github-ci`).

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

# kubernetes.tf (excerpt): Gateway API objects are not guaranteed to be in ClusterRole edit.
resource "kubernetes_role_v1" "ci_gateway" {
  metadata {
    name      = "cashight-ci-gateway"
    namespace = kubernetes_namespace_v1.cashight.metadata[0].name
  }
  rule {
    api_groups = ["gateway.networking.k8s.io"]
    resources  = ["gateways", "httproutes"]
    verbs      = ["get", "list", "watch", "create", "update", "patch", "delete"]
  }
  rule {
    api_groups = ["networking.gke.io"]
    resources  = ["healthcheckpolicies"]
    verbs      = ["get", "list", "watch", "create", "update", "patch", "delete"]
  }
}
```

- [x] **Step 1: Write the failing tests:** the provider's `attribute_condition` equals exactly the string in Global Constraints; the CI service account's `roles/iam.workloadIdentityUser` binding member is `principalSet://iam.googleapis.com/<pool>/attribute.repository/HuyNguyen260398/cashight` (not `*`); Artifact Registry `writer` is bound on the repository (not the project); the project-level binding for the CI SA is `roles/container.clusterViewer` only, via `google_project_iam_member`; a `kubernetes_role_binding_v1` in `cashight` binds ClusterRole `edit` to the CI SA email; `kubernetes_role_v1.ci_gateway` has exactly the two rules above and its binding targets the same user; the `LimitRange` defaults are `250m`/`256Mi`; the AWS role `cashight-gke-github-ci` trusts the existing GitHub OIDC provider with `StringEquals` on `token.actions.githubusercontent.com:sub` = `repo:HuyNguyen260398/cashight:ref:refs/heads/cashight-gke` and `:aud` = `sts.amazonaws.com`, and its policy SIDs are exactly `SpaDeploy`, `SpaInvalidate`, `ReadSmokeClientSecret`, `DeployGkeWorkers` (no `ecr:*`, no `eks:*`, no `dynamodb:*`, `sqs:*` or data-bucket access); `SpaDeploy`'s resources are exactly the new `cashight-gcp-frontend-*` bucket and its `/*`, `SpaInvalidate`'s is exactly the new distribution, `DeployGkeWorkers`' are exactly the two `cashight-gcp-*-worker` functions (and their versions/aliases), and no resource ARN in the policy contains `cashight-v2`.
- [x] **Step 2: Run.** Expected: FAIL.
- [x] **Step 3: Implement** `kubernetes.tf` (Namespace `cashight`, `LimitRange cashight-defaults`, `RoleBinding cashight-ci-edit`, `Role`+`RoleBinding cashight-ci-gateway`), `ci_identity.tf` (pool `github`, provider above, SA `cashight-v2-gke-ci`, bindings) and `aws_ci_role.tf` (copy the four statements from `terraform/v2/ci.tf`'s `cashight-v2-ci` policy — `SpaDeploy`, `SpaInvalidate`, `ReadSmokeClientSecret`, and `DeployMinimalWorkers` renamed `DeployGkeWorkers`, scoped to `cashight-gcp-parser-worker` and `cashight-gcp-invoice-parser-worker` — with `SpaDeploy`/`SpaInvalidate` pointing at this root's own `aws_s3_bucket.frontend` and `aws_cloudfront_distribution.frontend`, and `ReadSmokeClientSecret` on the user-pool ARN built from v1 remote state's `cognito_user_pool_id`; reference the account-level GitHub OIDC provider with a data source). Nothing in `terraform/v2` is edited.
- [x] **Step 4: Run tests and linters.** Expected: PASS.
- [x] **Step 5: Apply** (workstation). Then prove the RBAC: for `R` in `deployments configmaps services replicasets gateways.gateway.networking.k8s.io httproutes.gateway.networking.k8s.io healthcheckpolicies.networking.gke.io`, `kubectl auth can-i create $R -n cashight --as=cashight-v2-gke-ci@cashight.iam.gserviceaccount.com` → `yes`; the same in `-n default` → `no`. If any `yes` is missing, extend the Role and re-run.
- [x] **Step 6: Set repository variables** (`gh variable set`): `GKE_PROJECT_ID`, `GKE_WIF_PROVIDER`, `GKE_CI_SERVICE_ACCOUNT`, `GKE_ARTIFACT_REPOSITORY`, `GKE_AWS_CI_ROLE_ARN`, `GKE_FRONTEND_BUCKET`, `GKE_CLOUDFRONT_DISTRIBUTION_ID`, `GKE_COGNITO_SPA_CLIENT_ID` (from `gcp_spa_client_id`). None of them is secret. (Added in Task 9: `GKE_CLOUDFRONT_DOMAIN` from `cloudfront_domain_name`, for the web app smoke checks before DNS.)
- [x] **Step 7: Commit.** `git commit -m "feat(v2-gke): namespace bootstrap, Gateway RBAC and keyless CI identity"`

### Task 6: Overlay `deploy/cashight/overlays/v2-gke`

**Files:**
- Create: `deploy/cashight/overlays/v2-gke/{kustomization.yaml,serviceaccount.yaml,env.yaml,deployment.yaml,service.yaml,gateway.yaml,httproute.yaml,healthcheckpolicy.yaml}`
- Create: `scripts/platform/check-gke-manifests.sh` (modelled on `check-minimal-manifests.sh`, rendering with `kubectl kustomize`; unlike that overlay this one has CRDs, so kubeconform gets `-schema-location default` plus the Gateway API and GKE `HealthCheckPolicy` schemas from the datreeio CRDs-catalog, vendored or pinned by commit)
- Create: `scripts/v2-gke/check-overlay.sh` (compares overlay values with `terraform output -json` of `terraform/v2-gke-data` and `terraform/v2-gke`, like `scripts/v2-minimal/check-overlay.sh`)
- Modify: `.github/workflows/platform-ci.yaml` (run `check-gke-manifests.sh`)

**Interfaces:**
- Consumes: from `terraform/v2-gke`: `api_role_arn`, `static_ip_name`, `certificate_map_name`, `artifact_repository`, `gcp_spa_client_id`, `cognito_user_pool_id`; from `terraform/v2-gke-data`: `table_name`, `statements_bucket_name`, `uploads_bucket_name`, `cost_exports_bucket_name`.
- Produces: an overlay `kubectl apply -k` can apply with CI's namespace-scoped rights (Task 5).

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

- [x] **Step 1: Write the failing check** `check-gke-manifests.sh`: renders the overlay; asserts exactly one Deployment with 1 replica (2 replicas plus a `PodDisruptionBudget` since 2026-12-06, see the spec), `maxUnavailable: 0`, the `POD_TEMPLATE_HASH` Downward-API env, the four AWS env vars, a projected token with audience `sts.amazonaws.com`, requests == limits == `250m`/`256Mi`, `automountServiceAccountToken: false`; no `Ingress`, no `eks.amazonaws.com/role-arn` annotation, no `GEMINI_PARAM` key, `AI_SUMMARY_ENABLED: "false"`, `ALLOWED_ORIGIN: https://cashight-gcp.nghuy.link`, `COGNITO_CLIENT_IDS` exactly `<gcp_spa_client_id>,<smoke client id>` (and not v1's `spa` client ID), `TABLE_NAME: cashight-gcp`, `STATEMENTS_BUCKET`/`UPLOAD_BUCKET`/`EXPORT_BUCKET` starting with `cashight-gcp-statements-`/`cashight-gcp-uploads-`/`cashight-gcp-cost-exports-`, and no `cashight-v2` resource anywhere in the rendered output (table, buckets, origin): every `cashight-v2…` token is one of this stack's own `cashight-v2-gke*` names (`grep -oE 'cashight-v2[-a-z0-9.]*' | grep -v '^cashight-v2-gke'` prints nothing); the Gateway class `gke-l7-global-external-managed` with the certmap annotation; one HTTPRoute on `https` to `cashight-api:8080` for `api.cashight-gcp.nghuy.link`, one on `http` with a 301 `RequestRedirect` to `https`; a `HealthCheckPolicy` with path `/readyz`; every kind rendered is one CI's RBAC covers (Task 5 list); kubeconform passes with the Gateway API schemas.
- [x] **Step 2: Run** `bash scripts/platform/check-gke-manifests.sh`. Expected: FAIL (overlay missing).
- [x] **Step 3: Implement** the overlay. Copy `overlays/v2-minimal/{env,service}.yaml` unchanged except comments and these values: `TABLE_NAME` (→ `cashight-gcp`), `STATEMENTS_BUCKET`, `UPLOAD_BUCKET`, `EXPORT_BUCKET` (→ `terraform -chdir=terraform/v2-gke-data output -raw statements_bucket_name` / `uploads_bucket_name` / `cost_exports_bucket_name`, the `cashight-gcp-…-<account>` names), `ALLOWED_ORIGIN` (→ `https://cashight-gcp.nghuy.link`) and `COGNITO_CLIENT_IDS` (→ the Task 3 output `gcp_spa_client_id`, then the smoke client ID already in minimal's file); `COGNITO_USER_POOL_ID` stays the shared pool; set `cloud.google.com/neg: '{"ingress": true}'` on the Service; image name `asia-southeast1-docker.pkg.dev/cashight/cashight/cashight-backend` with a placeholder digest.
- [x] **Step 4: Run the check and `scripts/v2-gke/check-overlay.sh`** (the latter on the workstation against live outputs). Expected: PASS.
- [x] **Step 5: Commit.** `git commit -m "feat(deploy): v2-gke overlay with Gateway and AWS web-identity token"`

### Task 7: Operator scripts and guards

**Files:**
- Create: `scripts/v2-gke/{api-endpoint.sh,teardown.sh}` and tests in `scripts/__tests__/v2-gke-scripts.test.ts` (stub `kubectl`/`dig`/`gcloud`/`terraform` on `PATH`, following `scripts/__tests__/v2-minimal-scripts.test.ts`)

No v2 script gains a guard: the GKE stack shares nothing with v2 that two stacks could fight over (spec §4.2). The guards kept here protect this stack on their own merits: the teardown phrase, the refusal to tear down while the hostnames are live (it would leave DNS pointing at nothing), and the data root's exclusion from teardown (data must survive any cluster rebuild).

**Interfaces:**
- `api-endpoint.sh <api-host>`: waits up to 10 min for `kubectl get gateway cashight -n cashight -o jsonpath='{.status.addresses[0].value}'`; prints nothing if `<api-host>` resolves to that IP, else prints the bare `<ip>` (`wait-revision.sh`'s `CONNECT_TO` and `SMOKE_API_CONNECT_TO` take a bare target and build the `<api-host>:443:<target>:443` pair themselves); exit 1 if the Gateway never gets an address.
- `teardown.sh "destroy cashight-v2-gke"`: refuses without the exact phrase; refuses while `dns_live = true`; sets `deletion_protection = false`, applies, then destroys `terraform/v2-gke`. Never runs Terraform in `terraform/v2-gke-data` (the data survives) or `terraform/v2-workers`, and leaves the Google project (and everything in it that Terraform did not create).

- [x] **Step 1: Write the failing tests** (address present + resolves → empty; address present + not resolving → connect-to string; no address → exit 1; teardown without phrase → exit 1; teardown while live → exit 1; a successful teardown invokes the stubbed `terraform` only with `-chdir=terraform/v2-gke`, never `terraform/v2-gke-data` or `terraform/v2-workers`).
- [x] **Step 2: Run.** Expected: FAIL.
- [x] **Step 3: Implement.** `set -euo pipefail`, shellcheck-clean.
- [x] **Step 4: Run tests and `shellcheck`.** Expected: PASS.
- [x] **Step 5: Commit.** `git commit -m "feat(v2-gke): endpoint discovery and teardown guards"`

### Task 8: Worker Lambdas in `terraform/v2-workers` (created fresh)

**Files:**
- Create: `terraform/v2-workers/{versions.tf,providers.tf,backend.tf,main.tf,workers.tf,outputs.tf}`, `terraform/v2-workers/tests/workers.tftest.hcl`, `terraform/v2-workers/{.tflint.hcl,.checkov.yml}`
- Create: `scripts/v2-workers/deploy-workers.sh` (a copy of `scripts/v2-minimal/deploy-workers.sh` with the `cashight-gcp` function names) and a case for it in `scripts/__tests__/v2-gke-scripts.test.ts`
- Modify: `.github/workflows/tf-ci.yaml` (add a job for the root, copying the v2 root job)
- Not changed: `terraform/v2-minimal/workers.tf`, its tests and `scripts/v2-minimal/deploy-workers.sh` (its `cashight-v2-*` functions cannot clash with these).

**Interfaces:**
- `terraform/v2-workers/workers.tf` is copied from `terraform/v2-minimal/workers.tf` with the same addresses and arguments: for each of `parser_worker` and `invoice_parser_worker`, `aws_cloudwatch_log_group.<w>`, `aws_iam_role.<w>`, `aws_iam_role_policy.<w>`, `aws_lambda_function.<w>`, `aws_lambda_alias.<w>_live`, `aws_lambda_event_source_mapping.<w>`; plus the data sources `archive_file.worker_placeholder`, `aws_iam_policy_document.lambda_assume_role` and the two per-worker policy documents, and the `locals` block (`workers`, `worker_statements`, the SSM parameter ARN). Only the names and the data source change: functions and roles `cashight-gcp-parser-worker` and `cashight-gcp-invoice-parser-worker`, log groups `/aws/lambda/<function>`, and `local.v2` is replaced by `local.data = data.terraform_remote_state.data.outputs` (key `cashight/v2-gke-data/terraform.tfstate`) for the queue, table and bucket names and ARNs. The PDF password stays v1's SSM parameter `/cashight/prod/pdf-password`, read-only (spec §4.9).
- Tags: `Environment = v2-workers`.
- Produces outputs: both function names and ARNs.

- [x] **Step 1: Write the failing tests.** `workers.tftest.hcl` (`override_data` for the data root's state with `cashight-gcp` names and ARNs): two functions named `cashight-gcp-parser-worker` and `cashight-gcp-invoice-parser-worker`, memory, timeouts and reserved concurrency exactly as in `terraform/v2-minimal/workers.tf`; `lifecycle.ignore_changes` covers code and alias version; event source mappings have batch size 1 and the `cashight-gcp-parse` / `cashight-gcp-invoice-parse` queue ARNs; the environment's `TABLE_NAME`, `UPLOAD_BUCKET` and `STATEMENTS_BUCKET` come from the data root. Script test: `scripts/v2-workers/deploy-workers.sh` (stubbed `aws`) touches only the two `cashight-gcp` functions.
- [x] **Step 2: Run.** Expected: FAIL.
- [x] **Step 3: Implement** by copying the resource blocks and renaming as above (no `import` or `removed` blocks: nothing exists in AWS or in any state).
- [x] **Step 4: Run tests, linters and `shellcheck`**, and `grep -rn 'cashight-v2\|cashight/v2/terraform.tfstate' terraform/v2-workers scripts/v2-workers`. Expected: PASS, and the grep prints nothing.
- [x] **Step 5: Live.** Confirm first: `aws lambda get-function --function-name cashight-gcp-parser-worker` → `ResourceNotFoundException` (and the same for the invoice worker). Then `terraform -chdir=terraform/v2-workers init && plan` shows only creates → apply. Expected: both functions `Active`, alias `live` at version `1`, both event source mappings `Enabled` on the `cashight-gcp` queues; a second plan shows **No changes**.
- [x] **Step 6: Commit.** `git commit -m "feat(terraform): cashight-gcp worker Lambdas in their own root, terraform/v2-workers"`

### Task 9: Release workflow `v2-gke-release.yaml`

**Files:**
- Create: `.github/workflows/v2-gke-release.yaml`
- Create: `scripts/__tests__/v2-gke-release.test.ts` (modelled on `v2-minimal-release.test.ts`)
- Not changed: `v2-minimal-release.yaml`, `v2-release.yaml` and their tests.

**Interfaces:**
- Trigger: push to `cashight-gke` on the same paths as `v2-minimal-release.yaml` plus `deploy/cashight/overlays/v2-gke/**`, `scripts/v2-gke/**` and `scripts/v2-workers/**`; `workflow_dispatch` (no inputs).
- No job has a condition on a repository variable; the workflow never reads or sets `V2_TARGET`. Every run builds the image, deploys workers and API through the gate, then the SPA (spec §6: deploying the SPA before go-live is harmless).
- No job sets `environment:`. Permissions `id-token: write`, `contents: read`.

Steps (the deploy job), in order:
1. `google-github-actions/auth@v2` with `workload_identity_provider: ${{ vars.GKE_WIF_PROVIDER }}`, `service_account: ${{ vars.GKE_CI_SERVICE_ACCOUNT }}`.
2. Image job: `gcloud auth configure-docker asia-southeast1-docker.pkg.dev`; reuse the tag if it already exists (`gcloud artifacts docker images describe`), else `docker build --platform linux/amd64 --provenance=false` with the existing Dockerfile and push `${GKE_ARTIFACT_REPOSITORY}/cashight-backend:<sha>-amd64`; resolve the digest.
3. `aws-actions/configure-aws-credentials@v6` with `vars.GKE_AWS_CI_ROLE_ARN` (Task 5); `pnpm build:lambdas`.
4. `google-github-actions/get-gke-credentials@v2` with `cluster_name: cashight-v2-gke`, `location: asia-southeast1`, `use_dns_based_endpoint: true`.
5. `scripts/v2-minimal/record-revision.sh`, `scripts/v2-workers/deploy-workers.sh`, `scripts/platform/pin-image.sh` with the Artifact Registry name, `scripts/v2-minimal/version-release.sh`, `kubectl apply -k deploy/cashight/overlays/v2-gke`, `kubectl rollout status deployment/cashight-api -n cashight --timeout=5m`.
6. `scripts/v2-gke/api-endpoint.sh api.cashight-gcp.nghuy.link` → `connect_to`; `scripts/v2-minimal/wait-revision.sh` with it; mint the smoke token; `node scripts/smoke-serverless.mjs` with `SMOKE_EXPECT_AI_SUMMARY_DISABLED=true` and `SMOKE_API_CONNECT_TO`.
7. `scripts/v2-minimal/prune-config.sh` (continue-on-error).
8. On failure: `scripts/v2-minimal/rollback.sh` (it fails the job).

Workflow-level env: `API_URL: https://api.cashight-gcp.nghuy.link`, `APP_URL: https://cashight-gcp.nghuy.link` (the smoke suite reads them).

SPA job (`name: Frontend (cashight-gcp.nghuy.link)`): the static export with `NEXT_PUBLIC_API_BASE_URL: https://api.cashight-gcp.nghuy.link`, `NEXT_PUBLIC_APP_ORIGIN: https://cashight-gcp.nghuy.link`, `NEXT_PUBLIC_ENABLE_AI_SUMMARY: 'false'` `NEXT_PUBLIC_COGNITO_AUTHORITY: ${{ vars.COGNITO_AUTHORITY }}` (same pool as minimal) and `NEXT_PUBLIC_COGNITO_CLIENT_ID: ${{ vars.GKE_COGNITO_SPA_CLIENT_ID }}` (the dedicated client, not minimal's `COGNITO_SPA_CLIENT_ID`); `node scripts/verify-static-export.mjs`; AWS credentials from `vars.GKE_AWS_CI_ROLE_ARN`; `node scripts/deploy-frontend.mjs` with `FRONTEND_BUCKET: ${{ vars.GKE_FRONTEND_BUCKET }}` and `CLOUDFRONT_DISTRIBUTION_ID: ${{ vars.GKE_CLOUDFRONT_DISTRIBUTION_ID }}`.

- [x] **Step 1: Write the failing workflow tests:** the triggers are exactly `push` (branches `[cashight-gke]`) and `workflow_dispatch`; no job has an `if:` on `vars.*`; the SPA job runs only after the deploy job succeeds; the file contains no `V2_TARGET`, no `cashight-v2.nghuy.link`, no `cashight-v2-` resource name (other than `cashight-v2-gke*`), and no `V2_FRONTEND_BUCKET`/`V2_CLOUDFRONT_DISTRIBUTION_ID`/`V2_CI_ROLE_ARN`, and its SPA build sets both `cashight-gcp` origins; the workers step calls `scripts/v2-workers/deploy-workers.sh` (never `scripts/v2-minimal/deploy-workers.sh`); it has no `environment:` key, builds with `--provenance=false`, uses only pinned action SHAs (match the repo's pinning style), and never references `secrets.*` for cloud credentials.
- [x] **Step 2: Run.** Expected: FAIL.
- [x] **Step 3: Implement** the workflow by copying `v2-minimal-release.yaml` and applying the steps above. Keep the job summary lines for digest and cluster.
- [x] **Step 4: Run tests and `actionlint`.** Expected: PASS.
- [x] **Step 5: First live release:** the run triggered by merging this task into `cashight-gke` (or a `workflow_dispatch` on `cashight-gke`). Expected: green; both `cashight-gcp` Lambdas get a new version behind `live`; `/health` through `--connect-to` the static IP reports the new hash; smoke passes; `aws s3 ls s3://<GKE_FRONTEND_BUCKET>/index.html` lists the file.
- [x] **Step 6: Rollback drill:** push a commit on a throwaway branch merged into `cashight-gke` that makes `isReady` return false (as minimal's acceptance did), dispatch the workflow. Expected: `rollout status` times out, `rollback.sh` restores the recorded revision and the Lambda aliases, the job fails, `/health` keeps serving the previous hash. Revert and dispatch again: green.
- [x] **Step 7: Commit.** `git commit -m "ci(v2-gke): release workflow with health gate and rollback"`

### Task 10: End-to-end check on GKE before go-live (live)

**Files:**
- Modify: `docs/v2-gke.md` (acceptance record table, first rows)

- [x] **Step 1:** `kubectl get pods -n cashight` → exactly one `cashight-api` (two since #194), `Running`, on an Autopilot node.
- [x] **Step 2:** `kubectl get gateway cashight -n cashight` → `PROGRAMMED=True`, address = the static IP. Certificate `ACTIVE`.
- [x] **Step 3:** `curl --connect-to api.cashight-gcp.nghuy.link:443:<ip>:443 https://api.cashight-gcp.nghuy.link/health` → `ok`, valid certificate chain; `http://…` → 301 to `https://`.
- [x] **Step 4:** Smoke suite through `--connect-to` passes; summary routes answer 404. A preflight with `Origin: https://cashight-gcp.nghuy.link` gets that origin back in `Access-Control-Allow-Origin`; one with `Origin: https://cashight-v2.nghuy.link` does not.
- [x] **Step 4a:** The web app distribution, before DNS: `curl -I --connect-to cashight-gcp.nghuy.link:443:<cloudfront_domain_name>:443 https://cashight-gcp.nghuy.link/` completes TLS with a valid certificate for the hostname and returns the security headers, with status `200` and the SPA's `index.html` (deployed by the Task 9 release).
- [x] **Step 5:** Measure memory: `kubectl top pod -n cashight` and the container's `VmHWM` after a dashboard load through `--connect-to`. If peak RSS > 200 MiB, raise requests to keep the 1:1–1:6.5 ratio and record why.
- [x] **Step 6:** Logs: Cloud Logging shows the API's JSON lines; spot-check that no line contains a PAN-shaped number or an `Authorization` header (`gcloud logging read 'resource.type="k8s_container" AND resource.labels.namespace_name="cashight"' --project cashight --limit 200`).
- [x] **Step 7: Commit** the acceptance rows. `git commit -m "docs(v2-gke): pre-go-live acceptance"`

### Task 11: Go-live (live)

**Files:**
- Create: `scripts/v2-gke/go-live.sh` (+ tests in `scripts/__tests__/v2-gke-scripts.test.ts`)
- Modify: `terraform/v2-gke/dns.tf` (add, behind `var.dns_live`, `aws_route53_record.api` (A, TTL 60 → static IP) and `aws_route53_record.app` (`for_each` A and AAAA, alias → the new distribution, `evaluate_target_health = false`); no `import` blocks: neither record exists)
- Create: `terraform/v2-gke/monitoring.tf` (`google_monitoring_uptime_check_config.api`, `count = var.dns_live ? 1 : 0`)
- Modify: `terraform/v2-gke/tests/v2_gke.tftest.hcl`

**Interfaces:**
- `google_monitoring_uptime_check_config.api`: display name `cashight-gcp-api-health`, monitored resource `uptime_url` with `host = api.cashight-gcp.nghuy.link` and `project_id = var.project_id`, `http_check` on path `/health`, port 443, `use_ssl = true`, `validate_ssl = true`, period `60s`, timeout `10s`. No alert policy or notification channel (spec §12 question 3).
- `go-live.sh` refuses unless all of these hold:
  - the API certificate is `ACTIVE`; `api-endpoint.sh` returns a connect-to string whose `/health` answers `ok` over TLS; the latest `v2-gke-release.yaml` run on `cashight-gke` is green;
  - `index.html` is in `GKE_FRONTEND_BUCKET` (put there by the release, Task 9);
  - the dedicated client `cashight-gcp-spa` has exactly the two `cashight-gcp` URLs (Task 3), and the `cashight-gcp` uploads and cost-exports buckets' CORS rules allow exactly `https://cashight-gcp.nghuy.link` (Task 2a);
  - no record for `cashight-gcp.nghuy.link` or `api.cashight-gcp.nghuy.link` exists outside `terraform/v2-gke`'s state (`aws route53 list-resource-record-sets`; if one exists, something else owns the hostname: stop).
- As built (2026-12-06), beyond the list above: `/health` is checked through the static IP output (`--connect-to`), not `api-endpoint.sh`; the plan (`-var dns_live=true`, saved) must only create `aws_route53_record.api[0]`, `aws_route53_record.app["A"|"AAAA"]` and `google_monitoring_uptime_check_config.api[0]`; the CORS bucket names come from that plan's `uploads_bucket`/`cost_exports_bucket` outputs (pass-through from the data root); `--check` stops before any change; `dns_live = true` is written to `terraform.tfvars` before the saved plan is applied, so a later `apply.sh` keeps the records; DNS is awaited at the zone's nameserver, then at the local resolver (negative caching, up to 15 minutes); the smoke suite runs unauthenticated (`SMOKE_SCOPE=all`), because the release ran the authenticated checks and a second Cost Explorer refresh within 5 minutes gets `CACHE`.
- Then, in order: apply `terraform/v2-gke` with `dns_live=true` (records and uptime check); poll `dig +short` for both hostnames (API → static IP, app → CloudFront); run the smoke suite without `--connect-to`; `curl https://cashight-gcp.nghuy.link/` → `200`; `gcloud monitoring uptime list-configs --project cashight` lists `cashight-gcp-api-health`. It never reads or sets `V2_TARGET`.

- [x] **Step 1: Write the failing tests:** Terraform: `aws_route53_record.api` exists only when `dns_live = true`, type `A`, TTL 60, records = static IP; `aws_route53_record.app` exists only when `dns_live = true`, exactly A and AAAA, alias to the new distribution; no AAAA for the API; `google_monitoring_uptime_check_config.api` has count 0 when `dns_live = false` and 1 when `true`, with the host, path, port and SSL settings above; `dns_live` output mirrors the variable. Script: refuses for each failed precondition (cert not active, health fails, last run red, `index.html` missing, dedicated client URLs wrong, CORS origin missing, foreign record present), never applies DNS before those checks pass, and never calls `gh variable`.
- [x] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [x] **Step 5: Run `go-live.sh`.** Expected: both hostnames resolve within ~60–120 s; smoke green through DNS; `https://cashight-gcp.nghuy.link` loads.
- [x] **Step 6: Browser acceptance.** Sign in at `https://cashight-gcp.nghuy.link` with Google and with Cognito; it returns to the app. Upload the TPBank and VIB sample PDFs and check the parsed values against `CLAUDE.md` (this exercises the CORS origin on the `cashight-gcp` uploads bucket and the `cashight-gcp` workers). Confirm v1 sign-in at `https://cashight.nghuy.link` still works, and that a request to the GKE API with a token from v1's `spa` client gets 401.
- [x] **Step 7: Uptime check.** In Cloud Monitoring, `cashight-gcp-api-health` passes from every checker region within 5 min (`gcloud monitoring uptime list-configs --project cashight`, then the console's uptime page). Nothing alerts on failure until a notification channel is added (spec §12 question 3).
- [x] **Step 8: Document the rollback** in `docs/v2-gke.md` §5 (not run in production): `dns_live=false` + apply (removes both records and the uptime check). For a bad release, dispatch the workflow at a known-good commit.
- [x] **Step 9: Commit.** `git commit -m "feat(v2-gke): go-live script, cashight-gcp DNS records and uptime check"`

### Task 13: Docs, budget and cost record

**Files:**
- Modify: `docs/v2-gke.md` (complete: overview, prerequisites, apply, deploy and gate, rollback, go-live, teardown, logs, security notes, cost, acceptance record), `CLAUDE.md` (command-table rows for v2 on GKE: data root apply, apply, deploy, go-live, teardown, linking `docs/v2-gke.md`), `docs/diagrams/architecture-views.md` (add a GKE variant of view 1, or a note)
- Optional: `terraform/v2-gke/budget.tf` behind `enable_budget` (spec §12 question 2)

- [x] **Step 1:** (Done 2026-12-06. `docs/diagrams/architecture-views.md` exists only on `main`, not on `cashight-gke`, so the GKE view is the diagram in `docs/v2-gke.md` §1 instead.) Write the remaining sections of `docs/v2-gke.md`, mirroring `docs/v2-minimal.md`'s structure. The security section states the cross-cloud trust (one issuer, one subject, one audience), the WIF condition, the public node IPs decision, the DNS-only control-plane endpoint, that the project is shared (never deleted; non-authoritative IAM only), the data independence (own `cashight-gcp` data plane in `terraform/v2-gke-data`, never part of a teardown, starts empty; the authorization seed from v1's table; the shared dependencies of spec §4.9), and the domain section: `cashight-gcp.nghuy.link` / `api.cashight-gcp.nghuy.link`, where each origin is configured (spec §4.7 table) and the dedicated Cognito client `cashight-gcp-spa` (no v1 client edited). Note that the uptime check has no notification channel.
- [x] **Step 2:** (Approved at $55 on 2026-12-06: 1,421,000 VND, the billing account's currency; filtered on project `cashight` only, because the Gateway's load balancer carries no `environment` label and the project holds nothing else; see `docs/v2-gke.md` §11. Applied after merge.) If approved, add the budget ($40/month, 50/90/100 % alerts on actual spend), test that it filters on project `cashight` **and** label `environment = v2-gke` (the project is shared), apply.
- [x] **Step 3, ~7 days after go-live:** (Done 2026-12-15, Dec 12–14 data: Google ≈ $40.77/month, two pods kept; free-tier credit offsets the cluster fee; uptime check not billed; AWS ≈ $0.001/month; see `docs/v2-gke.md` §10.) fill the "Actual run rate" column: Google Billing Reports (project `cashight`, grouped by SKU, label `environment = v2-gke`) and AWS Cost Explorer (DynamoDB, S3, SQS, Lambda and CloudFront for the `cashight-gcp` resources). Confirm the free-tier credit is applied to the cluster fee and the uptime check is not billed. Expected: Google ≤ $40, the stack's AWS items < $1.
- [x] **Step 4:** (2026-12-06: `pnpm test` 1325 passed, `tsc` and `lint` clean (0 errors), `fmt -check -recursive` clean, all 8 roots with tests pass (v2-gke 29), the manifest checks and `check-overlay.sh` pass; `check-collector.sh` needs Docker, which was not running locally, and passes in CI. The sweeps match only comments (`go-live.sh` saying it never reads `V2_TARGET`; `aws_ci_role.tf` naming the role its policy was copied from) and negative test assertions (`!strcontains(..., "cashight-v2")`), no reference.) `pnpm test`, `pnpm tsc --noEmit`, `pnpm lint`, `terraform fmt -check -recursive`, every root's `terraform test`, `bash scripts/platform/check-gke-manifests.sh`, the other platform checks, and the independence sweep: `grep -rnE 'cashight/v2/terraform.tfstate|V2_TARGET' terraform/v2-gke-data terraform/v2-gke terraform/v2-workers scripts/v2-gke scripts/v2-workers deploy/cashight/overlays/v2-gke .github/workflows/v2-gke-release.yaml` prints nothing, and `grep -rhoE 'cashight-v2[-a-z0-9.]*' <same paths> | grep -v '^cashight-v2-gke'` prints nothing. Expected: all PASS.
- [x] **Step 5: Commit.** (Done in #201.) `git commit -m "docs(v2-gke): runbook, security notes and cost record"`

---

## Self-review against the spec

| Spec section | Task(s) |
|---|---|
| §1 verified state, greenfield, independent of v2 | Verified-state table, 0, 2a, 8 |
| §1.1 branching: everything into `cashight-gke`, no exceptions | Global Constraints, every task |
| §3 constraints: cross-cloud identity proven first | 4 (gate) |
| §3 TLS before go-live (DNS authorization) | 3, 4, 11 |
| §3 shared project `cashight` | 0, 3 (non-authoritative IAM, services), 7 (teardown keeps project) |
| §4.2 root, cluster, DNS-only endpoint, registry, IP, certificate, AWS role | 3, 4 |
| §4.2 remote state: `terraform/v2-gke-data` and v1 only | 3 (Step 3, grep in Step 4) |
| §4.2 shared IAM module, identical JSON | 2 |
| §4.2 WIF, CI SA, namespace bootstrap, RBAC incl. Gateway Role, CI role on own resources only | 5 |
| §4.2 no mutual exclusion with v2 | 3 (no EKS precondition), 7 (no v2 script guard) |
| §4.2 Cloud Monitoring uptime check, only with `dns_live` | 3 (`monitoring` service), 11 |
| §4.3 overlay (projected token, Gateway, HTTPRoutes, health check, `cashight-gcp` data names) | 6 |
| §4.4 logging | 10 (step 6) |
| §4.5 workers created fresh under `cashight-gcp` names, single owner | 8, 9 |
| §4.2 web app hosting for `cashight-gcp.nghuy.link` (bucket, CloudFront, `us-east-1` cert) | 3, 4, 10 (step 4a) |
| §4.7 domain: API origin, SPA build, smoke URLs | 6, 9 |
| §4.7/§4.8 S3 CORS origin on the `cashight-gcp` buckets | 2a, checked again by 11 |
| §4.2/§4.7 dedicated sign-in client `cashight-gcp-spa` (no v1 edit) | 3 (tests), 5 (repo variable), 6 (`COGNITO_CLIENT_IDS`), 9 (SPA build), 11 (go-live check, 401 for v1 tokens) |
| §4.8 data plane `terraform/v2-gke-data`, starts empty, authorization seed | 2a |
| §4.9 shared dependencies only | Global Constraints, 3, 5, 8, 13 (Step 4 sweep) |
| §6 release workflow, no `V2_TARGET`, provenance off, gate and rollback | 7, 9 |
| §7 phases A–D | 2a–5 (A), 8 (B), 9 (C), 11 (D) |
| §8 prices before apply, run-rate after | 1, 13 |
| §9 acceptance 1–12 | 2a (1), 3 (2), 4 (3), 10 (4), 9 and 5 (5), 11 (6), 8 (7), 11 (8), 6, 9 and 13 (9), 13 (10, 11), Global Constraints (12) |
| §12 open questions | 13 (budget); 11 (uptime alerts left to the user) |
