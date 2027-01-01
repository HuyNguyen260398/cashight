# GitOps with Argo CD Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Argo CD on `cashight-gke` deploys the API from Git, a failed release still rolls itself back, and a lost cluster can be rebuilt from a tested runbook.

**Architecture:** Terraform installs Argo CD in `terraform/cluster`. The release workflow renders each cluster's manifests and commits them to the branch `deploy`; Argo CD applies them, and the workflow only reads status, tests, and reverts on failure. It is introduced in five stages, each proven before the next.

**Tech Stack:** Argo CD 3.6.7, Terraform 1.15.2 (Helm and Kubernetes providers), GKE Autopilot, Kustomize, GitHub Actions, bash, vitest.

**Spec:** `docs/superpowers/specs/2026-12-30-gitops-argocd-design.md`

## Global Constraints

- Terraform is applied only from merged `main`, after its plan is shown and the owner says yes to that apply. Merges are the owner's. Building and deleting a cluster each need their own yes.
- Stop on any plan that shows something this plan does not list, above all a replace or destroy.
- Charts: `argo-cd` 10.20.14 and `argocd-apps` 2.0.10, from `https://argoproj.github.io/argo-helm`. Before Task 2, check for a newer patch of 3.6 and pin that instead.
- Argo CD never gets a cluster-wide write permission. If it cannot run without one, stop and ask the owner.
- No public address for Argo CD. No password, token or email address in Git, a workflow log or a Terraform output. The repository is public.
- Google budget 1,679,000 VND ($65); review line $60.
- Region `asia-southeast1` (Google), `ap-southeast-1` (AWS); project `cashight`; API host `api.cashight.nghuy.link`.
- Never run the full smoke suite by hand within 5 minutes of a release.
- Every script change is written test first, in `scripts/__tests__`, and passes `shellcheck`. Run `terraform fmt -recursive` after every `.tf` change.
- Commits end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`; PR bodies end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

## Review Focus

1. A release fails before it commits anything: the rollback must not revert the previous good release. Test in Task 4.
2. Argo CD is healthy on the previous commit while the new one is not applied: the release must keep waiting. Test in Task 3.
3. The first release to a new cluster fails: there is no earlier version to wait for, and the rollback must still finish and restore the Lambdas. Test in Task 6.
4. A cluster's folder leaves `main` while that cluster still runs: its file on `deploy` must stay, or Argo CD empties it. Test in Task 4.
5. Someone deletes a cluster with self-heal on: the Gateway must not come back during the deletion. Test in Task 1.

## File map

| Path | Responsibility |
|---|---|
| `terraform/cluster/argocd.tf` | Namespace, the two Helm releases, Argo CD's write role in `cashight`, the workflow's read role in `argocd` |
| `terraform/cluster/argocd-values.yaml` | Chart values: sizes, rights, polling, parts turned off |
| `scripts/gke/check-argocd.sh` | Renders the pinned chart and checks sizes and rights |
| `scripts/gke/wait-argocd.sh` | Waits until Argo CD has applied one exact commit |
| `scripts/gke/deploy-branch.sh` | The only writer of the branch `deploy`: head, commit, revert |
| `scripts/gke/release-clusters.sh` | Release across clusters, now through Git |
| `scripts/gke/rollback.sh` | Lambda aliases only, after Task 6 |
| `docs/runbooks/gke-cluster-lost.md` | Recovery when the cluster is gone |

---

# Stage 1: install

### Task 1: Prepare the cluster scripts and the budget

**Files:** Modify `scripts/gke/apply-cluster.sh`, `scripts/gke/delete-load-balancer.sh`, `terraform/gke/budget.tf`, `terraform/gke/tests/gke.tftest.hcl`, `docs/gke.md` (§10, §11). Test: `scripts/__tests__/gke-cluster-scripts.test.ts`.

**Interfaces:** Produces `apply-cluster.sh <name> [--plan-only] [--allow-destroy <address>]...`

- [ ] **Step 1: Write the failing tests**
  - `apply-cluster.sh`: a plan deleting `kubernetes_role_binding_v1.ci_edit` is refused without the option; accepted with `--allow-destroy kubernetes_role_binding_v1.ci_edit`; still refused when it also deletes `google_compute_global_address.api`, naming only that one; `--allow-destroy` without a value exits 1 before any call. The option never accepts an address starting with `google_` or `aws_`.
  - `delete-load-balancer.sh`: the call log has `kubectl delete application.argoproj.io cashight -n argocd` **before** the deletion of the Gateway; when `kubectl get crd applications.argoproj.io` fails, it skips that and continues; when the CRD exists and deleting the application fails, it stops before touching the Gateway.
- [ ] **Step 2: Run** `pnpm test scripts/__tests__/gke-cluster-scripts.test.ts`. Expected: the new tests fail.
- [ ] **Step 3: Implement both.** The option may repeat. Wait for the application's deletion (`--wait=true --timeout=2m`).
- [ ] **Step 4: Budget.** `units = "1679000"` in code and test; the comment says $65 at 25,834.5 VND per USD, for two API pods and Argo CD. `docs/gke.md`: budget $65, review line $60.
- [ ] **Step 5: Verify.** The script tests and `terraform -chdir=terraform/gke test` pass; `shellcheck scripts/gke/*.sh` is clean.
- [ ] **Step 6: Commit** `feat(gke): prepare the cluster scripts and budget for Argo CD`

### Task 2: Argo CD in `terraform/cluster`

**Files:** Create `terraform/cluster/argocd.tf`, `terraform/cluster/argocd-values.yaml`, `scripts/gke/check-argocd.sh`. Modify `versions.tf`, `providers.tf`, `variables.tf`, `.terraform.lock.hcl` (all platforms CI uses), `tests/cluster.tftest.hcl`, `.github/workflows/gke-ci.yaml`.

**Interfaces:**
- Produces: variable `argocd_mode`, one of `none`, `manual`, `auto`, `heal`; resources `kubernetes_namespace_v1.argocd`, `helm_release.argocd`, `helm_release.argocd_app` (`count = var.argocd_mode == "none" ? 0 : 1`), `kubernetes_role_v1.argocd_deploy`, `kubernetes_role_binding_v1.argocd_deploy`, `kubernetes_role_v1.ci_argocd_read`, `kubernetes_role_binding_v1.ci_argocd_read`; application and project both named `cashight` in namespace `argocd`.

| `argocd_mode` | `syncPolicy` |
|---|---|
| `none` | No application |
| `manual` | No `automated` block |
| `auto` | `automated: { prune: true, selfHeal: false }`, `syncOptions: [PruneLast=true]` |
| `heal` | `automated: { prune: true, selfHeal: true }`, `syncOptions: [PruneLast=true]` |

- [ ] **Step 1: Write the failing Terraform tests**, with `mock_provider "helm" {}`. Assert:
  - both chart versions equal the pins;
  - each mode gives exactly the table's policy; default `none`; any other value is refused;
  - the application reads `https://github.com/HuyNguyen260398/cashight`, revision `deploy`, path `clusters/${cluster_name}`, into namespace `cashight`, retries 3 times, and has no `finalizers` (deleting it must never delete the API);
  - the project allows only that repository and that namespace, no cluster-wide kind, and exactly ServiceAccount, ConfigMap, Service, Deployment, PodDisruptionBudget, Gateway, HTTPRoute, GCPGatewayPolicy, HealthCheckPolicy;
  - `argocd_deploy` is in `cashight`, allows get, list, watch, create, update, patch, delete on exactly those kinds, and binds only the service account `argocd-application-controller` of `argocd`;
  - `ci_argocd_read` is in `argocd`, allows get, list, watch on `applications` only, and binds only the release account.
- [ ] **Step 2: Run** `terraform -chdir=terraform/cluster test`. Expected: FAIL.
- [ ] **Step 3: Write `argocd-values.yaml`:** requests from the spec's table; memory limits twice the requests; the same for `redisSecretInit` (50m, 64Mi) and every init container; `dex.enabled: false`; `applicationSet.replicas: 0`; notifications off until Task 9; `global.networkPolicy.create: true`; `timeout.reconciliation: 60s`, `timeout.reconciliation.jitter: 0s`; `clusterRoleRules.enabled: true` with only get, list and watch, for `controller` and `server`. (Rendered on 2026-12-30: both cluster roles come out read-only.)
- [ ] **Step 4: Write `argocd.tf`.** The Helm provider signs in like the Kubernetes provider: `https://${local.cluster_dns_endpoint}` and the caller's token. `argocd_app` depends on `argocd`, both on `argocd_deploy`.
- [ ] **Step 5: Write `check-argocd.sh`.** It reads the chart version from `argocd.tf`, runs `helm template`, and prints one FAIL line for each container or init container without CPU and memory requests, each ClusterRole with a verb other than get, list or watch, and each Service that is not ClusterIP. Prove it catches problems: it must fail with an empty values file (`VALUES=/dev/null`). Add it to `gke-ci.yaml`, with that workflow also triggered by `terraform/cluster/argocd*`.
- [ ] **Step 6: Run** the Terraform tests and `check-argocd.sh`. Expected: PASS.
- [ ] **Step 7: Commit** `feat(gke): install Argo CD with Terraform`

### Task 3: Wait for one exact commit

**Files:** Create `scripts/gke/wait-argocd.sh`. Test: create `scripts/__tests__/gke-gitops.test.ts`, with the stub helpers of `gke-release-scripts.test.ts`.

**Interfaces:** Produces `wait-argocd.sh <commit-sha> [timeout-seconds=600]`, using the current `KUBECONFIG` and `POLL_SECONDS` (default 5). It reads `kubectl get application cashight -n argocd -o json`.

- [ ] **Step 1: Write the failing tests**
  - passes when `.status.sync.revision` is the commit, sync is `Synced`, health is `Healthy`, and the last operation is `Succeeded`, absent, or a failure of **another** commit (a revert to what already runs starts no operation);
  - keeps polling while it is `Synced` and `Healthy` on the **previous** commit, then passes when it moves;
  - keeps polling through `OutOfSync` and `Progressing`, and through a failed `kubectl` call;
  - fails at once, printing `.status.operationState.message`, when the operation for this commit is `Failed` or `Error`;
  - on timeout prints the last revision, sync and health seen; refuses anything but 40 hex characters.
- [ ] **Step 2: Run** `pnpm test scripts/__tests__/gke-gitops.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Step 4: run again. Expected: PASS. Step 5: commit `feat(gke): wait for Argo CD to apply a commit`

### Rollout 1 (owner)

- [ ] Pull request with Tasks 1 to 3; the owner merges; the release passes as before.
- [ ] Plan `terraform/gke`: exactly one change, the budget. With a yes, apply.
- [ ] `apply-cluster.sh cashight-gke --plan-only`. Expected: 6 to add (namespace, Argo CD, two roles, two bindings), nothing changed or destroyed. With a yes, apply.
- [ ] The owner opens the UI: `kubectl port-forward svc/argocd-server -n argocd 8080:443`, sets a new admin password, saves it in a password manager, and deletes `argocd-initial-admin-secret`.
- [ ] **Gate:** after 24 hours every pod in `argocd` is running without a restart, and the uptime check never failed. **Way back:** remove Argo CD from the code, and apply with `--allow-destroy` for exactly those addresses.

---

# Stage 2: observe

### Task 4: The deploy branch, recorded after each release

**Files:** Create `scripts/gke/deploy-branch.sh`. Modify `scripts/gke/release-clusters.sh`, `.github/workflows/gke-release.yaml`, `scripts/gke/check-release-triggers.sh`. Test: `gke-gitops.test.ts`, `gke-release.test.ts`.

**Interfaces:** Produces, with `DEPLOY_REMOTE` (default `origin`) and a temporary worktree of its own:
- `deploy-branch.sh head`: prints the head of `deploy`, or nothing when the branch does not exist;
- `deploy-branch.sh commit <cluster> <manifest-file> <main-sha>`: writes `clusters/<cluster>/manifests.yaml`, pushes, prints the new head;
- `deploy-branch.sh revert <sha>`: reverts every commit after `<sha>`, pushes once, prints the new head;
- `release-clusters.sh publish <work-dir>`: renders and commits every cluster, without waiting.

- [ ] **Step 1: Write the failing tests**, against a real bare repository in a temporary folder, not a stub:
  - the first commit creates the branch with only `clusters/<name>/manifests.yaml`, no application code;
  - a second identical commit pushes nothing and prints the current head;
  - committing one cluster leaves another cluster's file alone, also when that cluster's folder is no longer in `deploy/gke/clusters`;
  - after two commits, `revert` restores the first content and leaves both commits in the history;
  - `revert` to the current head pushes nothing;
  - a rejected push exits 1, and `--force` appears nowhere in the script;
  - a manifest that contains `set-by-cluster`, has no image digest or is empty is refused before any commit.
- [ ] **Step 2: Implement, run, expect PASS.** Commit message: `release(<cluster>): <main-sha12>`, with the workflow run's address in the body. Author: `github-actions[bot]`.
- [ ] **Step 3: Workflow.** Give only the `deploy` job `contents: write`. Add `Record the release on the deploy branch` after `Deploy and verify`; if it fails, the release fails and rolls back. Update two existing tests that this changes on purpose: `asks only for an OIDC token and read access`, and `never pushes to git` (now: only through `deploy-branch.sh`).
- [ ] **Step 4: `check-release-triggers.sh`** also fails when a workflow's push trigger names `deploy` or has no branch filter.
- [ ] **Step 5: Run** the three test files and the check. Expected: PASS. **Commit** `feat(gke): record every release on the deploy branch`

### Rollout 2 (owner)

- [ ] Pull request; the owner merges; the release creates `deploy`. Its file equals what runs: `kubectl diff` with it prints nothing.
- [ ] With a yes, add a ruleset for `deploy` that blocks deletion and force-pushes.
- [ ] Pull request: `argocd_mode = "manual"` in `clusters/cashight-gke.tfvars`. Plan: 1 to add. With a yes, apply.
- [ ] Write down real CPU and memory of each Argo CD pod after 24 hours. Above 80 % of a request: raise it, and update the spec's cost table.
- [ ] **Gate:** after two ordinary releases, Argo CD's difference shows only its own tracking annotation. Anything else: find the cause first. **Way back:** `argocd_mode = "none"`.

---

# Stage 3: switch

### Task 5: Automatic sync, before the workflow depends on it

- [ ] The owner reviews the difference in the UI and presses **Sync**, without prune. **Expected:** the pods are not restarted (same names and ages), and the Gateway keeps its address.
- [ ] Pull request: `argocd_mode = "auto"`. Plan: 1 to change. With a yes, apply. Releases still use `kubectl`; run one and confirm it passes.
- [ ] **Found on 2026-12-31:** `auto` first had no prune. After the first release the application stayed `OutOfSync`, because the previous release's ConfigMap was no longer in Git, and `wait-argocd.sh` would never have passed. Prune is now part of `auto`. Pull request; plan: 1 to change; with a yes, apply **before** Task 6 is merged.

### Task 6: Release and roll back through Git

**Files:** Modify `scripts/gke/release-clusters.sh`, `rollback.sh`, `version-release.sh` (comment), `.github/workflows/gke-release.yaml`. Delete `record-revision.sh`, `prune-config.sh` and their tests. Test: `gke-cluster-scripts.test.ts`, `gke-release.test.ts`, `gke-release-scripts.test.ts`.

**Interfaces:**
- Consumes: `wait-argocd.sh`, `deploy-branch.sh`, `wait-revision.sh`.
- Produces: `release-clusters.sh record|deploy|rollback <work-dir>`; `record` writes the branch head to `<work-dir>/deploy.head`; `rollback.sh <state-file>` restores Lambda aliases only and exits 1; environment variable `RELEASE_DRILL`.

- [ ] **Step 1: Write the failing tests**
  - `deploy`, for each cluster, live one first: render, commit, `wait-argocd.sh` with that commit, `wait-revision.sh`, smoke tests; the second cluster gets no commit when the first fails;
  - no script or workflow in the release calls `kubectl apply`, `delete`, `patch` or `rollout undo`;
  - `rollback` reverts to `deploy.head`, waits on every changed cluster for the reverted commit and for the restored version on `/health`, and exits 1;
  - `rollback` with nothing committed changes nothing on the branch;
  - `rollback` of a cluster's first release does not wait for that cluster;
  - a failing revert still lets the Lambda step run (`if: failure()` on both steps);
  - with `RELEASE_DRILL=<run-id>`, the rendered pod template gets the annotation `cashight.nghuy.link/drill: <run-id>`, and `deploy` exits 1 with `drill` in its message only after the smoke tests passed;
  - the workflow has a boolean input `drill`, default false, that only a manual start can set.
  - `deploy-branch.sh` refuses a manifest that lacks one of the kinds the API needs: with prune on, Argo CD would remove it (added 2026-12-31);
  - the Deployment has `progressDeadlineSeconds: 300`: with `PruneLast` a sync lasts until the new pods are healthy, and Argo CD starts no other sync before that, so a release that cannot start would hold up its own rollback for 10 minutes (added 2026-12-31).
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** Remove the steps for recording revisions, pruning and stage 2's separate recording. **Step 4: Run** `pnpm test scripts` and `shellcheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(gke): release and roll back through Git`

### Rollout 3 (owner)

- [ ] Merge. The release passes, with a commit on `deploy` and a sync in the UI.
- [ ] Pull request: `argocd_mode = "heal"`, also as the variable's default, so a new cluster starts that way. Plan: 1 to change. With a yes, apply.
- [ ] Delete the `cashight-env-*` ConfigMaps that no pod template uses and Argo CD does not track. List them for the owner first.
- [ ] **Failed release:** start the workflow with `drill`. Expected: it ends red; `deploy` has a revert; `/health` reports the previous version; the Lambda aliases are back; the uptime check never failed.
- [ ] **Manual change:** `kubectl scale deployment/cashight-api -n cashight --replicas=3`. Expected: back to 2 within a minute, visible in the UI.
- [ ] **Gate:** all three proven. **Way back:** `argocd_mode = "manual"`, then revert Task 6.

---

# Stage 4: lock down

### Task 7: Read-only release workflow

**Files:** Modify `terraform/cluster/kubernetes.tf`, `tests/cluster.tftest.hcl`.

- [ ] Test first: the release account has the ClusterRole `view` in `cashight` through a new binding `ci_view`, only get, list and watch in `ci_gateway`, and no binding to `edit`. `ci_edit` is removed rather than changed, because a binding's role cannot be changed in place.
- [ ] Implement and run the Terraform tests. Commit `feat(gke): the release can no longer write to the cluster`
- [ ] After the merge, plan. Expected: 1 to add, 1 to change, 1 to destroy (`ci_edit`). With a yes, apply with `--allow-destroy kubernetes_role_binding_v1.ci_edit`.
- [ ] Check with `kubectl auth can-i --as=<release account> -n cashight`: `update deployments` is no, `get replicasets` is yes. Then one release passes.

### Task 8: Runbooks and documentation

**Files:** Create `docs/runbooks/gke-cluster-lost.md`. Modify `docs/gke.md` (§1, §4, §5, §7, §9, §10), `docs/runbooks/gke-cluster-migration.md`, `README.md`, `CLAUDE.md`, `docs/codebase/{ARCHITECTURE,DIAGRAMS,INTEGRATIONS}.md`, comments that say there is no Argo CD.

- [ ] **`gke-cluster-lost.md`**, in this order:
  1. Decide which case it is, from the spec's table: does `kubectl get --raw /readyz` answer, and does the API?
  2. Argo CD only: pause it (`kubectl patch application cashight -n argocd --type merge -p '{"spec":{"syncPolicy":{"automated":{"enabled":false}}}}'`), work with `kubectl`, reinstall with `apply-cluster.sh`, turn automatic sync on again.
  3. Whole cluster: check the quota; **one** pull request adds `terraform/cluster/clusters/<new>.tfvars` and nothing else; build; wait for the certificate; **a second** adds `deploy/gke/clusters/<new>` and removes the lost folder; the release deploys to `<new>`; `switch-cluster.sh <new> --emergency`; then put back the admin password and email secret.
  4. Delete the lost cluster, so it is not billed.
  5. What is not covered: loss of the region.
- [ ] **Migration runbook:** the build's new number of resources, taken from a real `--plan-only`; Argo CD's first sync; rollback through Git.
- [ ] **`docs/gke.md`:** the new release and rollback, opening the UI, the emergency pause, rights, cost. **README:** the two GitOps diagrams replace `release-pipeline`, and its four files are deleted.
- [ ] Run `pnpm test scripts` and `pnpm test lib/__tests__/private-values.test.ts`. Expected: PASS. Commit `docs: GitOps with Argo CD, and recovering a lost cluster`

### Task 9: Notifications by email

**Files:** Modify `argocd-values.yaml`, `argocd.tf`, `variables.tf`, `tests/cluster.tftest.hcl`, `docs/gke.md` §16.

- [ ] Test first: triggers are exactly `on-sync-failed`, `on-health-degraded`, `on-sync-status-unknown`; the mail service reads `$email-username` and `$email-password` from `argocd-notifications-secret`; the chart does not create that Secret; variable `alert_email` (default empty, sensitive) adds the subscriptions, and empty adds none. It is set in the gitignored `terraform/cluster/terraform.tfvars`.
- [ ] Implement, run the Terraform tests and `check-argocd.sh`. Commit `feat(gke): email when Argo CD cannot sync`
- [ ] The owner creates a Gmail app password and the Secret, typing it at a prompt so that it stays out of the shell history. Merge, plan (2 to change), and with a yes apply.
- [ ] Send a test with `argocd admin notifications template notify` in the notifications pod. **Gate:** the owner confirms the email arrived.

---

# Stage 5: recovery drill

### Task 10: Rebuild from nothing, beside production

Costs about $4 a day while it runs. **Ask the owner for a yes to build, and later for one to delete.** Users stay on `cashight-gke` throughout.

- [x] Check the SSD quota: at least 500 GB must be free. Otherwise the owner asks Google for 1,000 GB first.
- [x] Follow `gke-cluster-lost.md` with `<new>` = `cashight-gke-2`, with two differences: keep the folder `cashight-gke`, and stop before the DNS switch. Note the time of every step.
- [x] **Expected:** Argo CD on `cashight-gke-2` deploys the API from `deploy` without a manual step; `switch-cluster.sh cashight-gke-2 --check` passes; `/health` answers through its address.
- [x] Pull request: remove its folder in `deploy/gke/clusters`. With a yes: `delete-cluster.sh "destroy cashight-gke-2"`. **Expected:** the Gateway does not come back, and production stays healthy. Then remove its `.tfvars`. (Its file on `deploy` stays: only releases write there, and nothing reads it.)
- [x] Correct the runbook, write down the measured time, and commit `docs: recovery drill record`.
- [ ] **Seven full days after stage 4:** compare the bill with the spec's cost table. Above $60 a month: tell the owner, with sizes to reduce.
