# Move to the `cashight-gke` Cluster Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Production runs on `cashight-gke`, users notice nothing, no live name says `v2`, and a tested runbook describes the move.

**Architecture:** A new folder, `terraform/cluster`, holds everything that belongs to one cluster, with one state per cluster. Releases deploy to every folder under `deploy/gke/clusters/`. A DNS change moves the traffic, and the old cluster is deleted after a 7-day soak.

**Tech Stack:** Terraform 1.15 in CI (S3 backend), GKE Autopilot, kustomize, GitHub Actions, bash, vitest.

**Spec:** `docs/superpowers/specs/2026-12-28-gke-cluster-migration-design.md`

## Global Constraints

- Terraform is applied only from merged `main`, after its plan is shown and the owner says yes to that apply.
- The certificate check, the build, the switch and the deletion each need their own yes. Merges are the owner's.
- Stop on any plan that shows something this plan does not list, above all a replace or destroy.
- No change to the CloudFront distribution, web app bucket, web app certificate, Cognito client, image registry or GitHub identity pool, other than labels and tags.
- The `cashight-gcp-*` names stay. No application behaviour changes.
- Region `asia-southeast1` (Google) and `ap-southeast-1` (AWS); project `cashight`; API host `api.cashight.nghuy.link`.
- Build after the bill check of 2027-01-02. Finish before 2027-03-02. Ask the owner if the switch has not happened 7 days after the build, or the old cluster still runs 14 days after the switch.
- The repository is public: never commit a `terraform.tfvars` holding private values, a plan file, an email, a token or a billing account.
- `docs/superpowers/` and `docs/plans/` keep old names.
- Commits end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`; PR bodies end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

## Review Focus

1. The second cluster fails after the first one passed: both must go back to the old release. Test in Task 5.
2. Someone runs `apply.sh` after the switch: the API's record must stay on the new cluster. Test in Task 6.
3. One cluster's plan runs against another cluster's state. Test in Task 3.
4. Deleting one cluster waits for, or touches, the other cluster's load balancer. Test in Task 7.
5. Two releases, or two clusters in one release, within 5 minutes: a cached Cost Explorer answer must not roll back a good release on the second cluster. Test in Task 5.

## File map

| Path | Responsibility |
|---|---|
| `terraform/cluster/` | One cluster: network, cluster, machine account, IP, TLS policy, certificate, map, API role, namespace, release rights |
| `terraform/cluster/clusters/<name>.tfvars` | Committed, non-private settings of one cluster |
| `terraform/gke/` | Everything that outlives a cluster, plus the old cluster until Task 12 |
| `deploy/gke/base/`, `deploy/gke/clusters/<name>/` | Shared manifests; the four values of one cluster |
| `scripts/gke/apply-cluster.sh` | Plan and apply one cluster |
| `scripts/gke/cluster-credentials.sh` | Write one cluster's kubeconfig |
| `scripts/gke/release-clusters.sh` | Record, deploy, roll back and prune across all clusters |
| `scripts/gke/switch-cluster.sh` | Point the API's DNS record at a cluster |
| `scripts/gke/delete-load-balancer.sh`, `delete-cluster.sh` | Take one cluster down; replace `teardown.sh` |
| `docs/runbooks/gke-cluster-migration.md` | The runbook and the record of this move |

---

# Stage 1: prepare

### Task 1: Prove the certificate approach

Creates temporary resources in Google Cloud and one temporary DNS record. **Ask the owner for a yes first.** If any step fails, clean up, stop and ask the owner.

- [ ] **Step 1: Record the live certificate:** `gcloud certificate-manager certificates describe cashight-v2-gke-api-main --location global --project cashight` (state and expiry).
- [ ] **Step 2: Create the approval:**

```bash
gcloud certificate-manager dns-authorizations create cashight-cert-check \
  --domain api.cashight.nghuy.link --type PER_PROJECT_RECORD --project cashight
```

  Expected: created, with a record name different from the live approval's. If that record already exists in the zone `nghuy.link.`, stop.
- [ ] **Step 3: Add its CNAME** to Route 53, TTL 60.
- [ ] **Step 4: Create two certificates,** `cashight-cert-check-a` and `-b`, for `api.cashight.nghuy.link`, both with `--dns-authorizations cashight-cert-check`.
  Expected: both `ACTIVE` within 60 minutes.
- [ ] **Step 5: Confirm the live certificate** is still `ACTIVE` with the same expiry, and `https://api.cashight.nghuy.link/health` answers `ok`.
- [ ] **Step 6: Delete** both certificates, the approval and the CNAME. List each kind and confirm only the live ones remain. Record the time to `ACTIVE` for the runbook.

### Task 2: Make `terraform/gke` ready for a second cluster

Branch for Tasks 2–8: `feat/gke-cluster-folder`, from `main`.

**Files:**
- Modify: `terraform/gke/{frontend,dns,main_domain,ci_identity,kubernetes,monitoring,billing_access,variables,outputs}.tf`, `terraform.tfvars.example`
- Test: `terraform/gke/tests/gke.tftest.hcl`

**Interfaces:**
- Produces: variables `live_cluster` (string, required) and `monitored_clusters` (list of strings, default `["cashight-v2-gke"]`); outputs `live_cluster`, `api_dns_authorization_id`, `ci_service_account_email` (now the new account), `artifact_registry_name` (`cashight`).

- [ ] **Step 1: Write the failing tests.** Set `live_cluster = "cashight-v2-gke"` in the file's variables, then:

| Run | Asserts |
|---|---|
| `web_bucket_is_never_force_destroyed` | with `deletion_protection = false`, `aws_s3_bucket.frontend.force_destroy == false`. Replaces `web_bucket_kept_while_protected`; the bucket part of `teardown_lifts_protection` goes |
| `api_record_follows_the_live_cluster` | with `live_cluster = "cashight-gke"`, `data.google_compute_global_address.live.name == "cashight-gke-api"` and the A record holds that address |
| `live_cluster_is_validated` | `"cashight"` and `""` are refused (`expect_failures`); `"cashight-gke-2"` is accepted |
| `lasting_certificate_approval` | `google_certificate_manager_dns_authorization.api`: name `cashight-gke-api`, type `PER_PROJECT_RECORD`, domain `api.cashight.nghuy.link` |
| `release_account_bindings` | `google_service_account.release.account_id == "cashight-gke-ci"`, with the same three grants as `ci_service_account_bindings` |
| `ci_rbac` (extend) | both role bindings have two subjects: the old and the new account's email |
| `alerts_cover_every_monitored_cluster` | with both names, the queries contain `cluster_name=~"cashight-gke\|cashight-v2-gke"` |

- [ ] **Step 2: Run them.** `terraform -chdir=terraform/gke test`. Expected: the new runs fail.
- [ ] **Step 3: Implement.**
  - `force_destroy = false`.
  - `live_cluster`: no default; must match `^cashight-([a-z0-9]+-)?gke(-[a-z0-9]+)?$`, so later names such as `cashight-gke-2` work. `data "google_compute_global_address" "live"` has the name `"${var.live_cluster}-api"`, and `aws_route53_record.api` and the outputs `static_ip_address` and `static_ip_name` use it.
  - Approval `google_certificate_manager_dns_authorization.api` and record `aws_route53_record.api_authorization`.
  - `google_service_account.release`, its three grants, and a second `subject` in both role bindings. The old account stays.
  - Alerts use `join("|", sort(var.monitored_clusters))`.
  - `billing_access.tf` no longer depends on the cluster.
- [ ] **Step 4: Run the tests, `validate`, `fmt -check` and tflint.** Expected: all pass.
- [ ] **Step 5: Commit:** `feat(terraform): let the GKE root outlive a cluster`

### Task 3: The cluster folder and its apply script

**Files:**
- Create: `terraform/cluster/{backend,versions,providers,main,variables,network,cluster,edge,identity,kubernetes,outputs}.tf`, `.tflint.hcl`, `.checkov.yml`, `clusters/cashight-gke.tfvars`, `tests/cluster.tftest.hcl`
- Create: `scripts/gke/apply-cluster.sh`
- Modify: `.github/workflows/tf-ci.yaml`, `scripts/__tests__/repo-layout.test.ts`
- Test: `scripts/__tests__/gke-cluster-scripts.test.ts` (new; same fake-command style as `gke-scripts.test.ts`)

**Interfaces:**
- Consumes: Task 2's outputs, through `terraform_remote_state` key `cashight/gke/terraform.tfstate`; also `data` and `shared`.
- Produces: variables `cluster_name`, `project_id`, `region`, `aws_region`, `release_channel`, `deletion_protection` (default `true`); outputs `project_id`, `cluster_name`, `cluster_location`, `static_ip_address`, `static_ip_name`, `certificate_map_name`, `certificate_name`, `ssl_policy_name`, `api_role_arn`. Command `apply-cluster.sh <cluster_name> [--plan-only]`.

- [ ] **Step 1: Write the failing Terraform tests,** with `cluster_name = "cashight-gke"`:

| Run | Asserts |
|---|---|
| `names_come_from_the_cluster_name` | cluster, network, subnet and map are `cashight-gke`; IP, TLS policy, certificate, map entry and API role are `cashight-gke-api`; machine account `cashight-gke-nodes` |
| `same_cluster_settings` | Autopilot, `asia-southeast1`, `REGULAR`, IP endpoint off, DNS endpoint on, `enable_components == ["SYSTEM_COMPONENTS"]`, label `environment = "gke"` |
| `machines_use_their_own_account` | `cluster_autoscaling[0].auto_provisioning_defaults[0].service_account` is the machine account |
| `machine_account_has_two_grants` | `roles/container.defaultNodeServiceAccount` on the project and `roles/artifactregistry.reader` on `cashight` |
| `api_role_trusts_one_subject` | issuer of this cluster, `system:serviceaccount:cashight:cashight-api`, audience `sts.amazonaws.com` |
| `certificate_uses_the_lasting_approval` | `dns_authorizations` is exactly Task 2's `api_dns_authorization_id`; the folder declares no approval and no Route 53 record |
| `release_rights` | both role bindings name only `ci_service_account_email` |
| `bad_name_is_refused` | `cluster_name = "test"` fails validation (same pattern as `live_cluster`) |

- [ ] **Step 2: Run them.** Expected: fail, as the folder has no resources.
- [ ] **Step 3: Implement the folder** by copying the cluster parts of `terraform/gke`, with their comments and checkov skips. The cluster depends on both machine-account grants, so no machine starts without the right to pull an image. Labels are `environment = "gke"`; tags `Environment = "gke"`. `backend.tf` has every setting except `key`. The `.tfvars` file holds `cluster_name = "cashight-gke"` and `project_id = "cashight"`.
- [ ] **Step 4: Write the failing script tests:**
  - `refuses a name without a committed tfvars file`: exit 1, no `terraform` call.
  - `keeps every cluster's state apart`: `init` has `-reconfigure` and `-backend-config=key=cashight/cluster/cashight-gke/terraform.tfstate`; every call has `TF_DATA_DIR` ending in `.terraform-clusters/cashight-gke` and never `-migrate-state`.
  - `applies the plan it showed`: `apply` gets the file that `plan` wrote; `--plan-only` never applies.
  - `refuses a plan that replaces or destroys`: a fake plan with a `delete` action exits 1 before `apply`.
- [ ] **Step 5: Implement `apply-cluster.sh`** and add `.terraform-clusters/` to `terraform/.gitignore`.
- [ ] **Step 6: CI and layout.** `tf-ci.yaml` gets a `cluster` job like `gke`'s, with the forbidden-resource guard and exactly one `google_container_cluster`. In `repo-layout.test.ts`, add `cluster` to the folder list, and assert that `terraform/cluster/backend.tf` has no `key` line.
- [ ] **Step 7: Run** `terraform -chdir=terraform/cluster test`, tflint, checkov, `actionlint`, `pnpm test scripts/__tests__`. Expected: all pass.
- [ ] **Step 8: Commit:** `feat(terraform): add a folder that builds one cluster`

### Task 4: Split the manifests

**Files:**
- Move: `deploy/gke/*.yaml` → `deploy/gke/base/`
- Create: `deploy/gke/clusters/cashight-v2-gke/kustomization.yaml`
- Modify: `scripts/gke/check-manifests.sh`, `check-overlay.sh`, `prove-identity.sh`, `.github/workflows/gke-ci.yaml`, `backend/shared/config.ts` (comment)
- Test: `scripts/__tests__/pin-image.test.ts`, `gke-release-scripts.test.ts`, `gke-cluster-scripts.test.ts`

**Interfaces:**
- Produces: `deploy/gke/base` (what `pin-image.sh` and `version-release.sh` edit); `check-overlay.sh <cluster_name>`; `prove-identity.sh <cluster_name>`; `check-manifests.sh` checks every folder under `clusters/`.

- [ ] **Step 1: Save today's render:** `kubectl kustomize deploy/gke > <scratchpad>/before.yaml`.
- [ ] **Step 2: Write the failing tests:**
  - `every cluster folder sets its own four values`: for each folder, the render has certificate map `<name>`, IP `<name>-api`, TLS policy `<name>-api` and role `arn:aws:iam::<account>:role/<name>-api`, and never `set-by-cluster`.
  - `check-overlay.sh reads the named cluster's outputs`: `cashight-v2-gke` reads `terraform/gke`; any other name reads its own state through `TF_DATA_DIR`.
- [ ] **Step 3: Implement.** In `base`, the four values are the literal `set-by-cluster`. Each cluster folder replaces them with JSON patches (`op: replace`), which keeps the order of the environment variables. The namespace and image pin stay in `base`.
- [ ] **Step 4: Compare:** `kubectl kustomize deploy/gke/clusters/cashight-v2-gke | diff <scratchpad>/before.yaml -`. Expected: no output.
- [ ] **Step 5: Run** `check-manifests.sh`, `check-overlay.sh cashight-v2-gke` and the script tests. Expected: all pass.
- [ ] **Step 6: Commit:** `refactor: keep each cluster's values in its own folder`

### Task 5: Release to every cluster

**Files:**
- Create: `scripts/gke/release-clusters.sh`, `scripts/gke/cluster-credentials.sh`
- Modify: `.github/workflows/gke-release.yaml`, `scripts/smoke-serverless.mjs`
- Test: `gke-cluster-scripts.test.ts`, `gke-release.test.ts`, `smoke-serverless.test.mjs`

**Interfaces:**
- Produces:
  - `cluster-credentials.sh <cluster_name> <kubeconfig>`: runs `gcloud container clusters get-credentials <name> --location asia-southeast1 --project cashight --dns-endpoint` with that `KUBECONFIG`.
  - `release-clusters.sh record|deploy|rollback|prune <work_dir>`: runs the existing scripts once per cluster with `KUBECONFIG=<work_dir>/<name>.kubeconfig` and state file `<work_dir>/<name>.state`. Reads `API_URL` and the smoke variables. Test seam: `CLUSTERS_DIR`.
  - `SMOKE_ACCEPT_CACHED_COSTS=true`; `inspectCostExplorerSmokeResponses(first, second, token, { acceptCachedFirst = false } = {})`.

- [ ] **Step 1: Write the failing tests:**
  - `a cached first cost answer passes only when accepted`: `CACHE` first fails by default and passes with `acceptCachedFirst: true`; the totals must still match.
  - `deploys to the live cluster first, with the strict cost check`: the cluster DNS points at goes first without `SMOKE_ACCEPT_CACHED_COSTS`; every other cluster gets it.
  - `rolls back every cluster when the second one fails`: the first passes and the second's `/health` never matches; then `rollback` calls `rollout undo` on both kubeconfigs, continues after one errors, and exits 1.
  - `finds no clusters`: an empty `CLUSTERS_DIR` exits 1.
  - Workflow: order is record, workers, pin, mint token, deploy, prune; roll back on `failure()` restores all clusters and then the Lambdas; `spa` still needs `deploy`; no cluster name appears in the workflow.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement.** `setup-gcloud` installs `gke-gcloud-auth-plugin`, and `release-clusters.sh record` fetches the credentials. The Lambdas keep their own state file, restored by one last `rollback.sh` call. The deploy job is named "Deploy and verify (every cluster)".
- [ ] **Step 4: Run** the script tests, shellcheck, actionlint and `check-release-triggers.sh`. Expected: all pass.
- [ ] **Step 5: Commit:** `feat: release to every cluster, or to none`

### Task 6: The switch script

**Files:**
- Create: `scripts/gke/switch-cluster.sh`
- Modify: `scripts/gke/go-live.sh`, `scripts/gke/apply.sh`
- Test: `gke-cluster-scripts.test.ts`, `gke-scripts.test.ts`

**Interfaces:**
- Produces: `switch-cluster.sh <cluster_name> [--check]`. Test seams `TFVARS`, `POLL_SECONDS`, as in `go-live.sh`.

- [ ] **Step 1: Write the failing tests.** The script refuses, before any apply and with `terraform.tfvars` unchanged, when:
  - the cluster has no folder under `deploy/gke/clusters/`;
  - its certificate is not `ACTIVE`;
  - `/health` through its IP is not `ok`, or its revision is not that cluster's newest `pod-template-hash`;
  - the latest release on `main` is not `completed success`;
  - the clusters' `cashight.nghuy.link/app-version` annotations differ;
  - the plan changes anything besides `update aws_route53_record.api[0]`.

  And: `--check` applies nothing; a good run saves `live_cluster = "cashight-gke"` **before** the apply, then waits for DNS and runs the smoke tests; `a later apply.sh keeps the switched cluster` (its plan gets no `live_cluster` override, and the file still holds the new name); switching to the live cluster changes nothing.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement.** The certificate name is `cashight-v2-gke-api-main` for the old cluster and `<name>-api` for any other. `go-live.sh` takes its certificate from the `live_cluster` output the same way, and its allowed creates gain the notification channel and the four alert policies. `apply.sh` stops if `terraform.tfvars` has no `live_cluster`.
- [ ] **Step 4: Run the tests and shellcheck.** Expected: all pass.
- [ ] **Step 5: Commit:** `feat: add the script that switches clusters`

### Task 7: Delete one cluster, not the stack

`teardown.sh` goes now rather than after the move, because from Task 2 on nobody may use it.

**Files:**
- Create: `scripts/gke/delete-load-balancer.sh`, `scripts/gke/delete-cluster.sh`
- Delete: `scripts/gke/teardown.sh` and its tests
- Test: `gke-cluster-scripts.test.ts`

**Interfaces:**
- Produces: `delete-load-balancer.sh "<cluster_name>"`; `delete-cluster.sh "destroy <cluster_name>"`, which works only on `terraform/cluster` states.

- [ ] **Step 1: Write the failing tests:**
  - `both refuse the live cluster`: when `live_cluster` names it, or when the zone's nameserver answers with its IP. No `kubectl` call.
  - `both refuse a cluster a release still deploys to`: its folder exists under `deploy/gke/clusters/`.
  - `ignores the other cluster's backends`: the filter names the cluster's network, and a leftover group on the other network does not block.
  - `stops while its own backends or IP remain`.
  - `delete-cluster.sh lifts protection in its own apply, then destroys one state only`: every call has that cluster's state key; none uses `terraform/gke`, `data` or `workers`.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement,** taking the in-cluster cleanup and the wait from `teardown.sh`. The filter is `network~/<cluster_name>$ AND name~-cashight-cashight-api-`.
- [ ] **Step 4: Run the tests and shellcheck.** Expected: all pass.
- [ ] **Step 5: Commit:** `feat: delete one cluster without touching the rest`

### Task 8: Runbook, docs, review and merge

**Files:**
- Create: `docs/runbooks/gke-cluster-migration.md`
- Modify: `docs/gke.md` (§1–§7), `CLAUDE.md`, `README.md`, `docs/codebase/STRUCTURE.md`, `docs/runbooks/gke-local-access.md`

- [ ] **Step 1: Write the runbook** with `<old>` and `<new>`, in the spec's order: prerequisites and quotas (SSD 500 GB, about 200 per cluster), build, test, switch, soak, delete, bill check. Each stage has its commands, expected output and way back. The point of no return stands out. "This move only" holds Tasks 1, 9 and 12. "Record" is an empty table: step, start, duration, result, surprise.
- [ ] **Step 2: Update the other docs:** the new folder, `live_cluster`, the scripts, and removing the whole stack by hand. No mention of `teardown.sh` remains outside `docs/superpowers`.
- [ ] **Step 3: Full checks:** `pnpm test`, `pnpm tsc --noEmit`, `pnpm lint`, Terraform tests for `gke`, `cluster`, `workers`, `monitoring` and `data`. Expected: all pass.
- [ ] **Step 4: One fresh review of the branch,** with this plan's Review Focus. Fix what matters, push, open the PR.
- [ ] **Step 5: The owner merges.** The merge releases to the old cluster through the new release script. Expected: all three jobs pass and `/health` reports the new revision. This proves the new release path while there is only one cluster.

---

# Stage 2: build (not before 2027-01-02)

### Task 9: New release account

- [ ] **Step 1: Bill check.** Confirm the monitoring setup costs nothing, and record it in `docs/gke.md` §16.
- [ ] **Step 2: Add `live_cluster = "cashight-v2-gke"`** to the local `terraform/gke/terraform.tfvars`.
- [ ] **Step 3: Plan `terraform/gke`.** Expected: **6 to add** (approval, its record, release account, three grants), **2 to change** (the two role bindings), **0 to destroy**. The API's A record must not appear. Show it, ask for a yes, then `bash scripts/gke/apply.sh`.
- [ ] **Step 4: Switch the release account.** With the owner's yes, set the repository variable `GKE_CI_SERVICE_ACCOUNT` to the output `ci_service_account_email`, then dispatch GKE Release. Expected: it passes as `cashight-gke-ci`. Way back: the old value.

### Task 10: Build the cluster

- [ ] **Step 1: Check quotas** (SSD, addresses, networks) and that no `cashight-gke*` cluster, network, IP or role exists.
- [ ] **Step 2:** `bash scripts/gke/apply-cluster.sh cashight-gke --plan-only`. Expected: **19 to add, 0 to change, 0 to destroy**: network, subnet, cluster, machine account and its two grants, IP, TLS policy, certificate, map, entry, OIDC provider, API role and policy, and five Kubernetes objects. Show it with the daily cost.
- [ ] **Step 3: With the owner's yes, build:** the same command without `--plan-only`. Note the start time: the 7-day limit begins.
- [ ] **Step 4: Check:** the certificate is `ACTIVE`; a second plan shows no changes; the machines use `cashight-gke-nodes`; `terraform/gke` plans no changes; `/health` on the live API is unaffected.

# Stage 3: test

### Task 11: Release to both, test and switch

Branch: `feat/deploy-cashight-gke`.

- [ ] **Step 1: Add** `deploy/gke/clusters/cashight-gke/kustomization.yaml` with its four values. In code, set `monitored_clusters` to both names, and make the dashboard's queries and its test use `cluster_name=~"cashight-gke|cashight-v2-gke"`.
- [ ] **Step 2: Run** `check-manifests.sh`, `check-overlay.sh cashight-gke`, `pnpm test scripts/__tests__` and the `gke` and `monitoring` Terraform tests. Expected: all pass. Commit, push, open the PR.
- [ ] **Step 3: The owner merges.** Expected: the release passes on both clusters, the live one first.
- [ ] **Step 4: Test the new cluster:** `prove-identity.sh cashight-gke` passes; two pods run in different zones; `/health` through its IP reports its revision; a TLS 1.1 connection is refused.
- [ ] **Step 5: Plan, show and, with a yes, apply** `terraform/gke` (expected: only the pod alerts' queries change) and `terraform/monitoring` (expected: only the dashboard changes).

**Stage 4: the switch**

- [ ] **Step 6:** `bash scripts/gke/switch-cluster.sh cashight-gke --check`. Expected: every check passes and the plan updates one record. Show it and **ask for a yes to switch**.
- [ ] **Step 7: Switch,** then confirm: DNS answers with the new IP; load balancer logs show user requests on the new cluster; the uptime check stays green; `docs/gke.md` §8 has no new errors.
- [ ] **Step 8: The owner signs in and uploads one statement.** Expected: it parses and appears. On any problem: `bash scripts/gke/switch-cluster.sh cashight-v2-gke`.

**Stage 5: the soak, 7 days**

- [ ] **Step 9: Make at least one release** in this time (dispatch one if nothing merged). Expected: it passes on both.
- [ ] **Step 10: Check the spec's five conditions** on day 7 and record them in the runbook. A failure caused by the new cluster means switching back, fixing, and starting the 7 days again.

# Stage 6: delete the old cluster

### Task 12: Remove `cashight-v2-gke`

**Ask the owner for a yes to delete before Step 1.**

- [ ] **Step 1: PR: stop deploying there.** Delete `deploy/gke/clusters/cashight-v2-gke`. The owner merges. Expected: the release passes on `cashight-gke` alone.
- [ ] **Step 2: Point of no return.** `bash scripts/gke/delete-load-balancer.sh cashight-v2-gke`. Expected: the old IP is free and no backend remains on the old network. The live API stays healthy.
- [ ] **Step 3: Lift protection.** Plan `terraform/gke` with `-var deletion_protection=false`. Expected: 1 to change, only the cluster's `deletion_protection`. With a yes, apply that plan.
- [ ] **Step 4: PR: remove the old cluster's code** from `terraform/gke`, branch `refactor/remove-old-cluster`:
  - delete `cluster.tf`, `network.tf`, `edge.tf`, `aws_identity.tf`, `kubernetes.tf`, the API half of `main_domain.tf`, the old account in `ci_identity.tf`, the two grants in `node_identity.tf`, the `kubernetes` provider, `deletion_protection`, the cluster outputs and their tests;
  - keep `google_project_iam_member_remove.node_editor` without its `depends_on`;
  - `monitored_clusters` and the dashboard name only `cashight-gke`;
  - the special cases for `cashight-v2-gke` go from `switch-cluster.sh`, `go-live.sh` and `check-overlay.sh`;
  - in `tf-ci.yaml`, the `gke` job requires **zero** clusters.

  Run all checks. The owner merges.
- [ ] **Step 5: Forget the five Kubernetes objects.** Save a copy of the state in the scratchpad (never in the repository), then with a yes: `terraform state rm` for `kubernetes_namespace_v1.cashight`, `kubernetes_limit_range_v1.defaults`, `kubernetes_role_binding_v1.ci_edit`, `kubernetes_role_v1.ci_gateway` and `kubernetes_role_binding_v1.ci_gateway`.
- [ ] **Step 6: Plan `terraform/gke`.** Expected: the pod alerts' queries change, and exactly these **19** are destroyed:

```
google_container_cluster.this
google_compute_network.this
google_compute_subnetwork.this
google_compute_global_address.api
google_compute_ssl_policy.api
google_certificate_manager_certificate_map.api
google_certificate_manager_certificate_map_entry.api
google_certificate_manager_certificate.api_main
google_certificate_manager_dns_authorization.api_main
aws_route53_record.cert_authorization_main
aws_iam_openid_connect_provider.gke
aws_iam_role.api
aws_iam_role_policy.api
google_service_account.ci
google_service_account_iam_member.ci_workload_identity
google_artifact_registry_repository_iam_member.ci_writer
google_project_iam_member.ci_cluster_viewer
google_project_iam_member.node_default
google_artifact_registry_repository_iam_member.node_reader
```

  Compare the plan with this list by script. Anything else stops the work. Show it, ask for a yes, apply. Then apply `terraform/monitoring` (dashboard only), with a yes.
- [ ] **Step 7: Check:** only `cashight-gke` is listed; the live API, web app and uptime check are healthy; a dispatched release passes.

### Task 13: Last names, record and bill

- [ ] **Step 1: PR: rename in place,** branch `refactor/last-v2-names`: labels and tags to `gke`, `gke-data` and `gke-workers` in `terraform/{gke,data,workers}`; the Google budget to `cashight-gke`. In `repo-layout.test.ts`, `LIVE` and `LIVE_LABELS` become empty. Rename `v2` in the comments and links the test then finds, except links to dated documents.
- [ ] **Step 2:** After the merge, plan the three folders. Expected: only `labels`, `tags`, their computed copies and the budget's `display_name` change; 0 to add, 0 to destroy, no replace. Show, ask for a yes, apply.
- [ ] **Step 3: Finish the docs:** the runbook's record and corrections; `docs/gke.md` (the table of live `v2` names goes; note the date cost reports by tag change); `CLAUDE.md`; project memory.
- [ ] **Step 4: Final check of the spec's "Done when" list,** including no-change plans for `data`, `gke`, `cluster`, `workers`, `monitoring` and `shared`.
- [ ] **Step 5: One week later, check the bill:** one cluster, about $41 a month before credits. Record it in the runbook.
