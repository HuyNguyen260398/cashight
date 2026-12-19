# GKE main domain cutover and retirable v1 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve `cashight.nghuy.link` / `api.cashight.nghuy.link` from GKE, release only GKE from `main`, park v1 at `cashight-old`, then retire v1 so that `terraform apply` alone brings it back.

**Architecture:** A new root `terraform/shared` takes over, by `import`, everything GKE also depends on (table, statements bucket, Cognito pool and its auth guard Lambda, state bucket and KMS key, infra role, SSM secrets, Access Analyzer); `terraform/` forgets them with `removed` blocks and becomes the v1 app only. Releases move to `main`; hostnames move in two Terraform steps around a short cutover window.

**Tech Stack:** Terraform 1.15 (AWS `~> 6.0`, Google), `terraform test` with mock providers, GitHub Actions, bash + `jq`, kustomize overlay `deploy/cashight/overlays/v2-gke`.

**Spec:** `docs/superpowers/specs/2026-12-15-cashight-gke-main-domain-design.md` (approved 2026-12-15, corrected §8).

## Global Constraints

- Every task is a PR into `main`; Terraform is applied **only after merge**, never from a branch. Show the plan output to the owner before every live apply.
- No plan may create, replace or destroy: DynamoDB table `cashight`, bucket `cashight-statements`, Cognito pool `aws_cognito_user_pool.users`, Lambda `cashight-auth-guard`, bucket `cashight-tfstate`, KMS alias `alias/cashight-tfstate`.
- New state key: `cashight/shared/terraform.tfstate` in bucket `cashight-tfstate`, `kms_key_id = "alias/cashight-tfstate"`, `use_lockfile = true`, region `ap-southeast-1`.
- Final hostnames: GKE `cashight.nghuy.link`, `api.cashight.nghuy.link`; v1 `cashight-old.nghuy.link`, `api.cashight-old.nghuy.link`. `cashight-gcp.nghuy.link` and `api.cashight-gcp.nghuy.link` are removed at cutover.
- Tags in `terraform/shared`: `Project = "cashight"`, `Environment = "shared"`, `ManagedBy = "Terraform"`.
- Always `terraform fmt -recursive`; every root's `terraform test` passes; `pnpm test`, `pnpm tsc --noEmit`, `pnpm lint` stay clean.
- Soak before retirement: two weeks after a clean cutover; retirement (Task 9) needs the owner's explicit go at the time.

## Review Focus

1. **The move silently recreates a shared resource** (a missed attribute makes an import plan show `update` or `replace`). Expected: the phase stops. Pinned by `check-plan.sh move` in Task 1 and its use in Task 3.
2. **Retiring v1 takes sign-in with it** (pool or auth guard still in `terraform/`). Expected: a destroy plan of `terraform/` contains none of the protected resources. Pinned by `check-plan.sh retire` (Task 1) run in Task 9 and by the `terraform/tests` assertion added in Task 2.
3. **Both stacks deploy on one merge**, or nothing deploys. Expected: exactly the GKE release runs on a push to `main`. Pinned by `check-release-triggers.sh` (Task 5).
4. **Sign-in redirect fails on the new host** (Cognito callback not updated for one of the two clients). Expected: each client lists exactly its stack's host. Pinned by `terraform test` assertions in Tasks 6 and 8.
5. **CORS mismatch after a rename** (API allows one origin, SPA is served from another). Expected: overlay `ALLOWED_ORIGIN`, the release's `NEXT_PUBLIC_APP_ORIGIN` and `app_hostname` agree; v1's Lambdas, OpenAPI template and bucket CORS agree. Pinned by `check-overlay.sh` (Task 8) and `terraform/tests` (Task 6).

---

## Phase 1 — `terraform/shared`

### Task 1: Plan checker

**Files:**
- Create: `scripts/shared/check-plan.sh`, `scripts/shared/test-check-plan.sh`, `scripts/shared/fixtures/{move-ok,move-update,retire-ok,retire-table}.json`

**Interfaces:**
- Produces: `check-plan.sh move <plan.json>` and `check-plan.sh retire <plan.json>`; input is `terraform show -json <planfile>`; exit 0 = pass, 1 = fail with one `FAIL: <address> <actions>` line per offender.

- [ ] **Step 1: Write fixtures and `test-check-plan.sh`.** Fixtures are minimal `resource_changes` arrays. The test asserts: `move move-ok.json` → 0 (only `["no-op"]` with `importing`, and `["forget"]`); `move move-update.json` → 1 and prints `FAIL: aws_dynamodb_table.cashight ["update"]`; `retire retire-ok.json` → 0 (deletes of `aws_lambda_function.parser_worker` etc.); `retire retire-table.json` → 1 naming `aws_dynamodb_table.cashight`.
- [ ] **Step 2: Run** `bash scripts/shared/test-check-plan.sh`. Expected: FAIL (script missing).
- [ ] **Step 3: Implement `check-plan.sh`** with `jq`. `move`: any `change.actions` other than `["no-op"]`, `["read"]` or `["forget"]` fails. `retire`: any `delete` whose `type`/`change.before` matches the protected set fails — `aws_dynamodb_table` named `cashight`, `aws_s3_bucket` named `cashight-statements` or `cashight-tfstate`, `aws_cognito_user_pool`, `aws_lambda_function` named `cashight-auth-guard`, `aws_kms_key`. `set -euo pipefail`, shellcheck-clean.
- [ ] **Step 4: Run** the test. Expected: PASS. Run `shellcheck scripts/shared/*.sh`. Expected: clean.
- [ ] **Step 5: Commit** `feat(shared): plan checker for the shared-resource move and v1 retirement`.

### Task 2: Create `terraform/shared` and shrink `terraform/`

One PR; both roots change together.

**Files:**
- Create: `terraform/shared/{backend,versions,providers,main,variables,outputs,data,identity,auth_guard,state,secrets,imports}.tf`, `terraform/shared/tests/shared.tftest.hcl`
- Modify: `terraform/{data,s3,cognito,compute,security,state-security,github-oidc,outputs}.tf`, `terraform/main.tf` (remote state), new `terraform/removed.tf`; `terraform/tests/*.tftest.hcl` (move the assertions for moved resources into `terraform/shared/tests`)
- Modify: `.github/workflows/tf-ci.yaml` (add a `terraform/shared` job copied from the `v2-gke-data` job)

**Interfaces:**
- Produces (outputs of `terraform/shared`): `table_name`, `table_arn`, `statements_bucket_name`, `statements_bucket_arn`, `cognito_user_pool_id`, `cognito_user_pool_arn`, `cognito_user_pool_endpoint`, `cognito_domain`, `auth_guard_function_name`, `security_alerts_topic_arn`, `pdf_password_parameter_name`, `pdf_password_parameter_arn`, `gemini_parameter_name`, `gemini_parameter_arn`, `tfstate_kms_key_arn`.
- `terraform/` reads them as `data.terraform_remote_state.shared.outputs.*` and keeps its existing outputs `cognito_user_pool_id` and `statements_bucket_name` as pass-throughs until Task 3 lands (so GKE roots keep planning clean in between).

- [ ] **Step 1: Write `terraform/shared/tests/shared.tftest.hcl`** (mock AWS provider, `command = plan`). Assert: table name `cashight`, `PAY_PER_REQUEST`, keys `PK`/`SK`; bucket `cashight-statements` versioned and public access fully blocked; pool has `lambda_config` `pre_sign_up` and `pre_token_generation` equal to `aws_lambda_alias.auth_guard_live.arn`; Lambda name `cashight-auth-guard`, runtime `nodejs22.x`; state bucket `cashight-tfstate`; every output in the Interfaces list is non-null.
- [ ] **Step 2: In `terraform/tests/`**, add `override_data { target = data.terraform_remote_state.shared  values = { outputs = { cognito_user_pool_id = "ap-southeast-1_MOCK", table_name = "cashight", table_arn = "arn:aws:dynamodb:ap-southeast-1:111122223333:table/cashight", ... } } }` and a run asserting `aws_cognito_user_pool_client.spa.user_pool_id == "ap-southeast-1_MOCK"` and the parser worker's `TABLE_NAME == "cashight"` (the v1 root now takes them from shared state). Delete the assertions on moved resources from `terraform/tests/` (Step 1 re-creates them in `terraform/shared/tests`). Absence of the protected resources from `terraform/` is enforced by `check-plan.sh retire` (Task 9).
- [ ] **Step 3: Run** both roots' `terraform test`. Expected: FAIL.
- [ ] **Step 4: Move the resource blocks** listed in spec §5 Phase 1 (table, statements bucket and its sub-resources, Cognito pool, domain, resource server, Google IdP, clients `dev` and `smoke`, smoke authorization item, auth guard function, alias, role, attachment, two inline policies and their policy documents, log group, `cognito_auth_guard` permission, `auth_guard_denials` alarm, `security_alerts` topic and subscription, all of `state-security.tf`, `github_infra` role and attachment, both SSM parameters, Access Analyzer) into `terraform/shared` **byte-for-byte**, keeping resource names, so each `import { to = <same address>, id = <real ID> }` maps 1:1. Copy the variables they need (`allowed_email`, `region`, Google IdP secrets, etc.) with the same defaults. Use the auth guard's placeholder archive and `ignore_changes` exactly as in `compute.tf`. Add `lifecycle { prevent_destroy = true }` to the six protected resources (Global Constraints).
- [ ] **Step 5: In `terraform/`**, add `removed { from = <address>  lifecycle { destroy = false } }` for every moved resource (`terraform/removed.tf`), add `data "terraform_remote_state" "shared"`, and replace every reference to a moved resource with the shared output (Lambda env `TABLE_NAME`, IAM policy resources, the `spa` client's `user_pool_id`, the `api_4xx_burst` alarm's topic, etc.). Delete `aws_codedeploy_app.auth_guard` and `aws_codedeploy_deployment_group.auth_guard` **in Task 5, not here**.
- [ ] **Step 6: Run** `terraform fmt -recursive`, both roots' `terraform validate` and `terraform test`. Expected: PASS.
- [ ] **Step 7: Run locally (read-only)** with real credentials: `terraform -chdir=terraform/shared init && terraform -chdir=terraform/shared plan -out=shared.plan` then `terraform show -json shared.plan > shared.json && bash scripts/shared/check-plan.sh move shared.json`; same for `terraform/` (`v1.plan`). Expected: both PASS; shared shows `N to import, 0 to add, 0 to change, 0 to destroy`; v1 shows only forgets. Fix attribute drift in `terraform/shared` until it does. Put both plan summaries in the PR description.
- [ ] **Step 8: Commit** `feat(terraform): shared root for resources GKE depends on`, open the PR.

### Task 3: Apply the move and repoint the GKE roots

**Files:**
- Modify: `terraform/v2-gke/main.tf:18-30`, `terraform/v2-workers/main.tf:16-30`, `terraform/v2/main.tf` (the `v1` remote state → `shared`, key `cashight/shared/terraform.tfstate`; replace hard-coded `shared_table_name = "cashight"` with `outputs.table_name`); their `tests/*.tftest.hcl` overrides
- Modify: `terraform/` — drop the pass-through outputs `cognito_user_pool_id` and `statements_bucket_name`

- [ ] **Step 1 (after Task 2 merges): apply in this order**, re-running `check-plan.sh move` on each saved plan first: `terraform/shared` (imports), then `terraform/` (forgets; through Infrastructure Deploy). Then `terraform plan` on both: Expected: `No changes.`
- [ ] **Step 2: Repoint the three GKE/v2 roots.** Update the remote state blocks and their test overrides.
- [ ] **Step 3: Run** `terraform test` in `v2-gke`, `v2-workers`, `v2`. Expected: PASS. Locally `terraform plan` on `v2-gke` and `v2-workers`. Expected: `No changes.` (except the known ADO-metrics drift on `v2-gke`).
- [ ] **Step 4: Commit** `refactor(terraform): GKE roots read shared state`, PR, merge, then `terraform -chdir=terraform plan`: Expected: only the two outputs removed.
- [ ] **Step 5: Check sign-in** still works on `cashight-gcp.nghuy.link` (Google and Cognito) and on `cashight.nghuy.link`.

## Phase 2 — releases from `main`

### Task 4: GKE CI trusts `main` as well

**Files:**
- Modify: `terraform/v2-gke/ci_identity.tf:26` (`attribute_condition`: `assertion.ref in ['refs/heads/cashight-gke', 'refs/heads/main']`), `terraform/v2-gke/aws_ci_role.tf:13` (`github_ci_subject` becomes a list of both subjects), add `cashight-auth-guard` to the role's Lambda statement (`worker_functions` → rename `deploy_functions`, three names)
- Test: `terraform/v2-gke/tests/v2_gke.tftest.hcl:693,827` (expect both refs), new assertion that the Lambda statement covers exactly the three functions

- [ ] **Step 1: Update the tests**, run `terraform test` in `terraform/v2-gke`. Expected: FAIL.
- [ ] **Step 2: Implement**, run tests. Expected: PASS.
- [ ] **Step 3: Commit** `feat(v2-gke): CI trusts main and may deploy the auth guard`, PR, merge, `bash scripts/v2-gke/apply.sh` (show the plan: 2 in-place updates).

### Task 5: Switch the release to `main`

**Files:**
- Modify: `.github/workflows/v2-gke-release.yaml` (`on.push.branches: [main]`; header comment), `scripts/v2-workers/deploy-workers.sh` (add `auth-guard:cashight-auth-guard`; the `pdf.worker.mjs` check applies only to the two parser bundles), `.github/workflows/application-deploy.yaml` (remove the `pull_request` trigger; remove `auth-guard` from `FUNCTIONS`)
- Modify: `terraform/compute.tf` — delete `aws_codedeploy_app.auth_guard`, `aws_codedeploy_deployment_group.auth_guard`
- Create: `scripts/platform/check-release-triggers.sh`; add it to the "Platform checks" row in `CLAUDE.md` and to `platform-ci.yaml`'s shell job
- Modify: `CLAUDE.md` (release row, the GKE rows' "push to `cashight-gke`" → `main`), `docs/v2-gke.md` §4

**Interfaces:**
- `check-release-triggers.sh` (no args) exits 1 unless: `v2-gke-release.yaml` has `push.branches == ["main"]`; `application-deploy.yaml` has no `pull_request` key and has `workflow_dispatch`; no other workflow has a `push` trigger on `main`.

- [ ] **Step 1: Write `check-release-triggers.sh`**, run it. Expected: FAIL (two violations).
- [ ] **Step 2: Implement the workflow, script and Terraform changes.** Run the checker: Expected: PASS. `terraform -chdir=terraform test`: Expected: PASS.
- [ ] **Step 3: Commit** `ci: release GKE from main; v1 deploys by dispatch only`, PR. After merge: the GKE release runs on that push; Expected green, and `aws lambda get-alias --function-name cashight-auth-guard --name live` points at a new version. Apply `terraform/` (2 destroys, the CodeDeploy app and group).
- [ ] **Step 4: Sign in** on both hosts (exercises the new auth guard version).

### Task 6: Drop the `cashight-gke` trust

- [ ] **Step 1:** Tests in `v2_gke.tftest.hcl` expect only `refs/heads/main`; implement in `ci_identity.tf` and `aws_ci_role.tf`; `terraform test` PASS; remove `cashight-gke` and `cashight-v2` from the branch lists in `ci.yaml`, `tf-ci.yaml`, `platform-ci.yaml`.
- [ ] **Step 2: Commit** `chore(v2-gke): CI trusts main only`, PR, merge, `apply.sh`.

## Phase 3 — v1 to `cashight-old`

### Task 7: Rename v1

**Files:**
- Modify: `terraform/acm.tf` (frontend cert SAN `cashight-old.nghuy.link`; new regional cert for `api.cashight-old.nghuy.link` with validation), `terraform/api.tf` (new `aws_api_gateway_domain_name` + base path mapping + record for `api.cashight-old.nghuy.link`), `terraform/edge.tf` (CloudFront alias and Route 53 record for `cashight-old.nghuy.link`), `terraform/cognito.tf` (`spa` client: add `https://cashight-old.nghuy.link/auth/callback/` and `/signin/`), `terraform/compute.tf` (`ALLOWED_ORIGIN = local.v1_origin` on every API Lambda), `terraform/api-openapi.yaml.tftpl` (origin from a template variable), `terraform/data.tf:95,216` (bucket CORS), a `local.v1_origin = "https://cashight.nghuy.link"` in `terraform/main.tf` used by all of the above
- Modify: `.github/workflows/application-deploy.yaml:289-292` (`NEXT_PUBLIC_*` from the same two values)
- Test: `terraform/tests/auth_api_edge.tftest.hcl`

Two PRs, so v1 never breaks:

- [ ] **Step 1 (PR A, add):** tests assert the `-old` alias, certs, API domain and callback URLs exist **alongside** the current ones and that `ALLOWED_ORIGIN`, the OpenAPI origin and bucket CORS all equal `local.v1_origin`. FAIL → implement → PASS. Merge; apply `terraform/` through Infrastructure Deploy. Check `curl -s -o /dev/null -w '%{http_code}' https://cashight-old.nghuy.link/` → `200` and `curl -s -o /dev/null -w '%{http_code}' -A cashight-check https://api.cashight-old.nghuy.link/dashboard` → `401` (API Gateway answers on the new name; no token).
- [ ] **Step 2 (PR B, switch):** set `local.v1_origin = "https://cashight-old.nghuy.link"` and the deploy workflow's `NEXT_PUBLIC_APP_ORIGIN`/`NEXT_PUBLIC_API_BASE_URL` to the `-old` names; tests updated. Merge; apply `terraform/`; dispatch CI on `main` then Application Deploy with that run ID.
- [ ] **Step 3: Check:** sign in at `cashight-old.nghuy.link` (Google), upload a TPBank PDF, dashboard shows it. `cashight.nghuy.link` still serves v1 at this point.

## Phase 4 — main names to GKE

### Task 8: Cutover

**Files:**
- Modify: `terraform/v2-gke/main.tf:45-46` (`app_hostname = "cashight.nghuy.link"`, `api_hostname = "api.cashight.nghuy.link"`), `terraform/v2-gke-data/main.tf:5` (`gcp_origin`), `deploy/cashight/overlays/v2-gke/{env,httproute,gateway}.yaml`, `.github/workflows/v2-gke-release.yaml:311-314` and its smoke URLs, `scripts/v2-gke/go-live.sh` defaults, `scripts/v2-gke/check-overlay.sh`
- Modify: `terraform/edge.tf` and `terraform/api.tf` (v1 drops `cashight.nghuy.link` alias, `frontend_prod` record, the `api.cashight.nghuy.link` domain/record), `terraform/acm.tf` (old names out of the v1 certs), `terraform/cognito.tf` (`spa` client: drop main-host URLs)
- Test: `terraform/v2-gke/tests/v2_gke.tftest.hcl` (hostnames, CloudFront alias, Certificate Manager domain, `cashight-gcp-spa` callbacks = `https://cashight.nghuy.link/auth/callback/` only), `terraform/tests/auth_api_edge.tftest.hcl` (no main-host alias, record or callback in v1)

**Interfaces:**
- `check-overlay.sh` additionally fails unless these three agree: the overlay's `ALLOWED_ORIGIN`; `https://` + the HTTPRoute hostname with its leading `api.` removed; the release workflow's `NEXT_PUBLIC_APP_ORIGIN`.

- [ ] **Step 1 (prepare, PR C):** in `terraform/v2-gke` add the **new** certificates only — ACM (us-east-1) for `cashight.nghuy.link` with Route 53 validation records, Certificate Manager DNS authorization + certificate for `api.cashight.nghuy.link` (plus its CNAME) — as additional resources, not yet attached. Tests FAIL → implement → PASS. Merge, `apply.sh`; wait until `gcloud certificate-manager certificates describe` shows `ACTIVE` and the ACM cert `ISSUED`.
- [ ] **Step 2 (switch, PR D for `terraform/` and PR E for GKE):** write the tests and the `check-overlay.sh` rule above; FAIL → implement → PASS (`terraform test` in both roots, `bash scripts/v2-gke/check-overlay.sh`, `bash scripts/platform/check-gke-manifests.sh`). Remove the `cashight-gcp` hostnames and the now-unused old certs in PR E.
- [ ] **Step 3: Cutover window** (tell the owner first): merge PR D → apply `terraform/` (v1 releases the names). Merge PR E → apply `terraform/v2-gke-data` then `bash scripts/v2-gke/apply.sh`; the push to `main` runs the GKE release with the new origins. Expected: release green, including smoke.
- [ ] **Step 4: Check:** Google and Cognito sign-in at `cashight.nghuy.link`, TPBank and VIB uploads, uptime check green from all 6 regions, `cashight-old.nghuy.link` still works. Rollback if not: revert PR E and PR D, apply both roots, dispatch Application Deploy.
- [ ] **Step 5: Docs:** `docs/v2-gke.md` (domains, runbook), `CLAUDE.md` ("What you're building" item 7 and the deploy rows: GKE is production; v1 is `cashight-old`), memory. Commit `docs: GKE serves cashight.nghuy.link`.

## Phase 5 — retire v1

### Task 9: Bring-back runbook and retirement

**Files:**
- Create: `docs/v1-bring-back.md`
- Modify: `CLAUDE.md` (v1 rows point to the runbook)

- [x] **Step 1: Write `docs/v1-bring-back.md`:** `terraform -chdir=terraform apply` (Infrastructure Deploy), dispatch CI on `main`, dispatch Application Deploy with that run ID, then sign-in and upload checks at `cashight-old.nghuy.link`; note the Lambdas start from the placeholder archive until the deploy runs. Commit, PR, merge. (As written: CI cannot be dispatched, so the runbook uses a pull request's CI run, and it also resets the two repository variables whose IDs change.)
- [ ] **Step 2 (after the two-week soak and the owner's go):** `terraform -chdir=terraform plan -destroy -out=retire.plan && terraform show -json retire.plan > retire.json && bash scripts/shared/check-plan.sh retire retire.json`. Expected: PASS; show the plan to the owner.
- [ ] **Step 3: Destroy** through the documented path. Empty the v1 frontend, uploads, cost-exports and artifacts buckets first if `force_destroy` is off (owner confirms; these hold no statement data).
- [ ] **Step 4: Check:** `terraform -chdir=terraform/shared plan` → `No changes.`; sign-in and an upload at `cashight.nghuy.link` work; `cashight-old.nghuy.link` no longer resolves.
- [ ] **Step 5:** Record the retirement date in `docs/v1-bring-back.md`; commit.
