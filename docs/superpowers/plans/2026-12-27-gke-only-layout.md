# GKE-Only Repository Layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The repository holds one production stack under plain names, v1 under `terraform/legacy/`, and no EKS code, with production unchanged except the alert emails' text.

**Architecture:** Two PRs. PR 1 (Tasks 1–5) moves the release scripts production borrows from retired folders, deletes the EKS code and moves v1. PR 2 (Tasks 6–10) renames the production folders and their state keys. A layout test pins the result.

**Tech Stack:** Terraform 1.15 (S3 backend), kustomize, GitHub Actions, bash, vitest.

**Spec:** `docs/superpowers/specs/2026-12-27-gke-only-layout-design.md`

## Global Constraints

- Nothing live is renamed: names, labels and tags such as `cashight-v2-gke` and `environment = "v2-gke"` stay (project 2).
- No application behaviour changes. Comments and test fixtures may change.
- `docs/superpowers/` and `docs/plans/` keep old names. Only this spec and plan are edited there.
- Use `git mv`, so history follows the files.
- Terraform is never applied from an unmerged branch. The owner runs applies, or gives an explicit yes for that apply.
- Stop on any plan showing a create, replace or destroy.
- Never commit a `terraform.tfvars`, `backend.hcl`, plan file, email, token or Grafana URL. The repository is public.
- Gitignored files that belong to the owner are listed and shown before deletion, and deleted only after a yes.
- Commits end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. A renamed root initialised against an empty state would plan to create production again. Task 9 compares states before any plan, and refuses creates.
2. A moved script missing from the release workflow's `paths` would silently stop triggering releases. Task 2 adds the test.
3. A deleted test file may hold the only tests of a script production still uses. Task 2 moves those tests before Task 3 deletes anything.
4. Infrastructure Deploy started with its defaults must not recreate v1. Task 4 adds the test.
5. Links in the runbooks an owner follows during an incident must still open. Task 5 adds the test.

---

# PR 1: remove the old stacks

Branch: `refactor/gke-only-layout` (already holds the spec and this plan).

### Task 1: Prove the EKS stack is gone, and archive its code

**Interfaces:**
- Produces: tag `archive/eks`; a baseline of managed-resource counts and plans for the production roots, kept in the session scratchpad.

- [ ] **Step 1: The owner signs in:** `aws sso login --profile main-admin`
- [ ] **Step 2: Count managed resources in every state** in `s3://cashight-tfstate` (read-only).
  Expected: 0, or no state object, for `cashight/{v2,v2-minimal,platform,platform-base,grafana}/terraform.tfstate`. Any other number stops PR 1 and goes to the owner.
- [ ] **Step 3: Baseline plans** with `-lock=false` for `shared`, `v2-gke-data`, `v2-gke`, `v2-workers`, `v2-gke-grafana`. `shared` needs the CI secrets, so take its baseline from an Infrastructure Deploy run with `action=plan`, `root=terraform/shared`.
  Expected: no changes, except `enable_metrics = true -> false` in `v2-gke`. Record anything else as existing drift.
- [ ] **Step 4: Tag and push** the current `origin/main`:
  `git tag -a archive/eks origin/main -m "Last commit with the EKS stacks" && git push origin archive/eks`

### Task 2: Move the release scripts production borrows

**Files:**
- Move to `scripts/gke/`: from `scripts/v2-minimal/`: `record-revision.sh`, `rollback.sh`, `version-release.sh`, `wait-revision.sh`, `prune-config.sh`; from `scripts/platform/`: `pin-image.sh`, `mint-smoke-token.sh`, `check-release-triggers.sh`, and `check-gke-manifests.sh` as `check-manifests.sh`
- Create: `scripts/__tests__/gke-release-scripts.test.ts`, `scripts/__tests__/repo-layout.test.ts`
- Modify: `.github/workflows/v2-gke-release.yaml`, `.github/workflows/platform-ci.yaml`, `scripts/__tests__/{v2-gke-release,pin-image}.test.ts`, and every other file that `git grep` finds naming a moved script

**Interfaces:**
- Produces: `scripts/gke/<name>.sh` with unchanged arguments, output and exit codes. `repo-layout.test.ts`, extended by later tasks.

- [ ] **Step 1: Write the failing test** in `repo-layout.test.ts`:

```ts
const workflow = parse(readFileSync('.github/workflows/v2-gke-release.yaml', 'utf8'));
const text = readFileSync('.github/workflows/v2-gke-release.yaml', 'utf8');
const called = [...new Set(text.match(/(?<=(?:bash|node) )scripts\/[\w./-]+/g))];

it('runs no script from a retired stack', () => {
  expect(called.filter((s) => /^scripts\/(platform|v2|v2-minimal)\//.test(s))).toEqual([]);
});
it.each(called)('%s exists and triggers a release when it changes', (script) => {
  expect(existsSync(script)).toBe(true);
  const covered = workflow.on.push.paths.some((p: string) =>
    p.endsWith('/**') ? script.startsWith(p.slice(0, -2)) : p === script);
  expect(covered).toBe(true);
});
```

  `parse` stands for the `yq -o=json` conversion the existing workflow tests use; no YAML package is added.
- [ ] **Step 2:** `pnpm test scripts/__tests__/repo-layout.test.ts`. Expected: FAIL, naming the `scripts/platform` and `scripts/v2-minimal` scripts.
- [ ] **Step 3: Move the scripts and update callers.** In the release workflow's `paths`, `scripts/gke/**` replaces the two `scripts/platform/*.sh` entries and `scripts/v2-minimal/**`.
- [ ] **Step 4: Move the tests.** From `v2-minimal-release.test.ts`, move the `describe` blocks for `wait-revision.sh`, `record-revision.sh`, `rollback.sh`, `mint-smoke-token.sh`, `version-release.sh` and `prune-config.sh`, with their helpers, to `gke-release-scripts.test.ts`. `rollback.sh` and `version-release.sh` tests use the GKE overlay and the `cashight-gcp` workers where they used the minimal ones. `pin-image.test.ts` uses the GKE overlay. Leave only `deploy-workers.sh` and `api-endpoint.sh` of v2 minimal behind.
- [ ] **Step 5:** `pnpm test scripts` and `shellcheck scripts/gke/*.sh`. Expected: PASS, and the six moved blocks have the same number of tests as before (21).
- [ ] **Step 6:** `bash scripts/gke/check-manifests.sh && bash scripts/gke/check-release-triggers.sh`. Expected: both OK.
- [ ] **Step 7: Commit** `refactor(scripts): move the release scripts GKE uses to scripts/gke`

### Task 3: Delete the EKS code

**Files:**
- Delete: `terraform/{v2,v2-minimal,platform,platform-base,grafana}`; `terraform/modules/` except `cashight_api_access`; `deploy/{platform,workloads}`; `deploy/cashight/base`; `deploy/cashight/overlays/{v2,v2-minimal}`; what is left of `scripts/platform` and `scripts/v2-minimal`; `scripts/v2`; `scripts/local/telemetry-{drill,audit}.ts`; `docs/{platform,v2-minimal,v2-resources,observability}.md`
- Delete tests: `check-overlay`, `destroy-platform-guard`, `platform-scripts`, `seed-authz`, `smoke-analysis`, `telemetry-audit`, `v2-minimal-release`, `v2-minimal-scripts`
- Move: `.github/workflows/platform-ci.yaml` → `gke-ci.yaml` (name "GKE CI")
- Modify: `.github/workflows/{tf-ci,ci}.yaml`, `.yamllint.yml`, comments in `backend/server/http-server.ts` and `backend/shared/config.ts`, `backend/__tests__/{allowed-origin,s3-test-event}.test.ts`

- [ ] **Step 1: Add the failing test** to `repo-layout.test.ts`: none of the deleted directories has a tracked file (`git ls-files <dir>` is empty for each), and no file under `.github`, `scripts`, `deploy`, `backend` or `terraform` contains one of their paths, apart from this test.
- [ ] **Step 2:** Run it. Expected: FAIL, listing the directories.
- [ ] **Step 3: Delete.** First check that `package.json` has no script using a deleted file, and that nothing outside the deleted tests imports the telemetry tools.
- [ ] **Step 4: Update CI.**
  - `gke-ci.yaml` keeps: the manifest check, release triggers, yamllint, kubeconform for kustomizations, shellcheck on `scripts/gke/*.sh scripts/v2-gke/*.sh scripts/v2-workers/*.sh scripts/shared/*.sh`, and the `cashight_api_access` test, TFLint and Checkov. It drops the root matrix, Argo CD, Helm and collector steps. Its `paths` list only what still exists.
  - `tf-ci.yaml` drops the `grafana` and `v2` jobs.
  - `.yamllint.yml` drops the Helm chart ignore.
- [ ] **Step 5: Replace the retired hostname in fixtures** (`ci.yaml`, `allowed-origin.test.ts`) with `https://cashight-test.nghuy.link`, and the bucket in `s3-test-event.test.ts` with `cashight-test-uploads-123456789012`.
- [ ] **Step 6:** Run in parallel: `pnpm test`, `pnpm tsc --noEmit`, `pnpm lint`, the two `scripts/gke/check-*.sh`, `yamllint -c .yamllint.yml deploy`, and `terraform test` in `modules/cashight_api_access`, `v2-gke` and `v2-workers`. Expected: all pass.
- [ ] **Step 7: Commit** `chore: delete the retired EKS stacks`

### Task 4: Move v1 to `terraform/legacy/`

**Files:**
- Move: every tracked file directly in `terraform/`, and `terraform/tests/`, to `terraform/legacy/`. `terraform/.gitignore` stays, because its patterns cover every root; so does any file the kept roots share.
- Modify: `.github/workflows/{infrastructure-deploy,application-deploy,tf-ci}.yaml`, `scripts/__tests__/{application-deploy-hosts,public-artifacts}.test.ts`, `docs/v1-bring-back.md`, path comments in `backend/server/*.ts` and `backend/shared/api-response.ts`

**Interfaces:**
- Produces: root `terraform/legacy`, state key unchanged (`cashight/terraform.tfstate`).

- [ ] **Step 1: Add the failing tests** to `repo-layout.test.ts`:
  - `git ls-files 'terraform/*.tf'` lists no file directly in `terraform/`.
  - `infrastructure-deploy.yaml` input `root` has options `['terraform/shared', 'terraform/legacy']` and default `'terraform/shared'`.
  - `terraform/legacy/backend.tf` contains `cashight/terraform.tfstate`.
- [ ] **Step 2:** Run. Expected: FAIL on the first two and the missing file.
- [ ] **Step 3: Move and update.** `infrastructure-deploy.yaml` uses `inputs.root` only as the working directory, so its options, default and description are all that change there. In `tf-ci.yaml` the v1 job works in `terraform/legacy`, and its recursive `fmt` check still covers all of `terraform/`.
- [ ] **Step 4:** In `terraform/legacy`: `terraform init -backend=false && terraform validate && terraform test`; then `terraform fmt -check -recursive terraform`; then `pnpm test`. Expected: all pass.
- [ ] **Step 5: Commit** `refactor(terraform): move v1 to terraform/legacy`

### Task 5: Documentation and PR 1

**Files:**
- Modify: `CLAUDE.md`, `README.md`, `AGENTS.md`, `docs/v2-gke.md`, `docs/container-runtime.md`, `docs/local-development.md`, `docs/codebase/*.md`, and any other file under `docs/` that links to something deleted or moved

- [ ] **Step 1: Add the failing test** to `repo-layout.test.ts`: every relative Markdown link in `CLAUDE.md`, `README.md`, `AGENTS.md`, `docs/*.md`, `docs/runbooks/*.md` and `docs/codebase/*.md` points at an existing file. If links were already broken on `main`, fix them in this task.
- [ ] **Step 2:** Run. Expected: FAIL, listing links to the four deleted guides.
- [ ] **Step 3: Update the docs.** `CLAUDE.md`'s Commands table drops the v2 test day, platform, v2 persistent and v2 minimal rows. `docs/v2-gke.md` gains one line on how to find the EKS code: tag `archive/eks`.
- [ ] **Step 4: Full check:** `pnpm test`, `pnpm tsc --noEmit`, `pnpm lint`, `pnpm build:servers`, `pnpm build:lambdas`. Expected: all pass, and `git diff --stat origin/main -- app components lib packages frontend` is empty.
- [ ] **Step 5: Commit** `docs: describe GKE as the only stack`; push; open PR 1 into `main`.
- [ ] **Step 6: Review** the branch once with a fresh reviewer. Fix Critical and Important findings.
- [ ] **Step 7: The owner merges.** Watch the release, which now runs from the moved scripts. Expected: green, `/health` answers with the new revision. If it fails, its own rollback restores the old revision; revert the merge.

---

# PR 2: plain names for production

Branch: `refactor/gke-only-names`, from `main` after PR 1's release is green.

### Before Task 6: finish moving the account budget

Added 2026-12-28. Task 1 found one live resource in an EKS root: the budget `cashight-account-monthly` in `cashight/platform-base/terraform.tfstate`. The owner chose to move it to `terraform/shared`. PR 1 adds its code and an import block. In this order, after PR 1's release is green:

- [ ] **Step 1:** Run Infrastructure Deploy with `root=terraform/shared`, `action=plan`, `plan_check=move`. Expected: 1 to import, 0 to add, change or destroy. Never use `plan_check=none` for this.
- [ ] **Step 2:** With the owner's yes, run it again with `action=apply`, `plan_check=move`.
- [ ] **Step 3:** With the owner's yes, remove the old state entry, never the budget. The root exists only under the tag, so use a temporary worktree of `archive/eks`: in `terraform/platform-base`, `terraform init`, then `terraform state rm aws_budgets_budget.account_monthly`. Never run `destroy` there.
- [ ] **Step 4:** Remove the import block from `terraform/shared/budget.tf` and the override in its test, in PR 2. Not before Step 2: without the import, Terraform would try to create the budget again.

### Task 6: Rename the Terraform roots and state keys

**Files:**
- Move: `terraform/v2-gke-data` → `data`, `v2-gke` → `gke`, `v2-workers` → `workers`, `v2-gke-grafana` → `monitoring`; `gke/tests/v2_gke.tftest.hcl` → `gke.tftest.hcl`, and the other roots' test files likewise
- Modify: each `backend.tf`; remote state keys in `gke/main.tf` and `workers/main.tf`; `gke/cluster.tf`; `gke/monitoring.tf`; `.github/workflows/tf-ci.yaml`

**Interfaces:**
- Produces: state keys `cashight/{data,gke,workers,monitoring}/terraform.tfstate`. Resource addresses and output names do not change.

- [ ] **Step 1: Add the failing test** to `repo-layout.test.ts`: `terraform/` contains exactly `data`, `gke`, `legacy`, `modules`, `monitoring`, `shared` and `workers`; and for each of the four renamed roots, the `key` in `backend.tf` is `cashight/<folder>/terraform.tfstate`.
- [ ] **Step 2: Change the expected cluster setting first** in `gke.tftest.hcl`: `enable_metrics == true`. Run `terraform test`. Expected: FAIL on that assertion.
- [ ] **Step 3: Rename and update.** Set `enable_metrics = true` and explain in the comment: Autopilot keeps it on and it is not billed. Alert texts name `docs/gke.md` and `deploy/gke/deployment.yaml`. `Environment` and `environment` values stay as they are.
- [ ] **Step 4: Update `tf-ci.yaml`** job names, folders and the guards that name the old folders. Remove the guards against v2's hostname and state, which no longer exist.
- [ ] **Step 5:** For each root, in parallel: `init -backend=false`, `validate`, `test`, `tflint`; `fmt -check -recursive`; Checkov on `gke`. Expected: the same test counts as before the rename (`gke` 38, `monitoring` 4).
- [ ] **Step 6: Commit** `refactor(terraform): give the production roots plain names`

### Task 7: Rename the scripts, manifests and release workflow

**Files:**
- Move: `scripts/v2-gke/*` and `scripts/v2-workers/deploy-workers.sh` → `scripts/gke/`; `deploy/cashight/overlays/v2-gke` → `deploy/gke`; `.github/workflows/v2-gke-release.yaml` → `gke-release.yaml` (name "GKE Release", group `gke-release`); tests `v2-gke-release` → `gke-release`, `v2-gke-scripts` → `gke-scripts`
- Modify: `gke-ci.yaml`, `scripts/gke/*.sh`, `scripts/smoke-serverless.mjs` (comments), `deploy/gke/*.yaml` (comments), `scripts/__tests__/deployment-function-inventory.test.mjs`

**Interfaces:**
- Consumes: folders from Task 6.
- Produces: `scripts/gke/{apply,go-live,teardown,prove-identity,check-overlay,api-endpoint,bootstrap-project,deploy-workers}.sh`. The teardown phrase stays `destroy cashight-v2-gke`, the live cluster's name.

- [ ] **Step 1: Save the rendered manifests** before moving: `kubectl kustomize deploy/cashight/overlays/v2-gke > <scratchpad>/before.yaml`
- [ ] **Step 2: Add the failing test** to `repo-layout.test.ts`: in tracked files under `terraform` (except `legacy`), `scripts`, `deploy` and `.github`, every match of `/[\w-]*\bv2[-_][\w-]*/gi` is one of the live names:

```ts
const LIVE = ['cashight-v2-gke', 'cashight-v2-gke-api', 'cashight-v2-gke-api-main',
  'cashight-v2-gke-ci', 'v2-gke', 'v2-gke-data', 'v2-workers'];
```

  The last three are allowed only as a label or tag value (`nvironment = "…"`) and in tests of it. Links to files in `docs/superpowers/` are skipped.
- [ ] **Step 3:** Run. Expected: FAIL, listing the old paths.
- [ ] **Step 4: Move and update** until it passes. The workflow's `paths` lose `scripts/v2-*` and list `scripts/gke/**`, `deploy/gke/**` and `.github/workflows/gke-release.yaml`.
- [ ] **Step 5:** `kubectl kustomize deploy/gke | diff <scratchpad>/before.yaml -`. Expected: no output.
- [ ] **Step 6:** `pnpm test`, `shellcheck scripts/gke/*.sh scripts/shared/*.sh`, `check-manifests.sh`, `check-release-triggers.sh`. Expected: all pass.
- [ ] **Step 7: Commit** `refactor: rename the GKE scripts, manifests and release workflow`

### Task 8: Rename the runbook

**Files:**
- Move: `docs/v2-gke.md` → `docs/gke.md`
- Modify: every link to it, `CLAUDE.md`, `README.md`, `docs/codebase/*.md`, `docs/runbooks/gke-local-access.md`, `docs/v1-bring-back.md`

- [ ] **Step 1: Move it.** The link test fails. Expected: it lists each stale link.
- [ ] **Step 2: Update.** Commands and paths use the new names. The introduction describes GKE as the stack, not as "v2 on GKE". Dated records keep their facts. Add a short table: live names that still say `v2`, and that project 2 replaces them.
- [ ] **Step 3:** `pnpm test scripts/__tests__/repo-layout.test.ts`, then `git grep -nE 'scripts/v2|terraform/v2|overlays/v2|docs/v2-gke' -- ':!docs/superpowers' ':!docs/plans'`. Expected: PASS, and matches only in `repo-layout.test.ts`.
- [ ] **Step 4: Commit** `docs: rename the GKE runbook`; push; open PR 2. Its description says: do not merge until the state copy (Task 9) is verified.
- [ ] **Step 5: Review** as in Task 5, Step 6.

### Task 9: Copy the state and prove the plans

Writes four new objects to the state bucket. **Ask the owner for a yes first.** No other apply may run from here until PR 2 is merged.

- [ ] **Step 1: Confirm nothing holds a lock:** no `*.tflock` object under `cashight/`.
- [ ] **Step 2: Confirm the new keys do not exist.** If one does, stop.
- [ ] **Step 3: Copy** for each pair (`v2-gke-data`→`data`, `v2-gke`→`gke`, `v2-workers`→`workers`, `v2-gke-grafana`→`monitoring`):

```bash
aws s3 cp "s3://cashight-tfstate/cashight/$old/terraform.tfstate" \
  "s3://cashight-tfstate/cashight/$new/terraform.tfstate" \
  --sse aws:kms --sse-kms-key-id alias/cashight-tfstate
```

- [ ] **Step 4: Compare** old and new. Expected for each: same lineage, serial, managed-resource count and SHA-256 of the content.
- [ ] **Step 5: Copy** `terraform.tfvars` to `terraform/gke/` and `terraform/monitoring/`. `git status` must not list them.
- [ ] **Step 6: `terraform init -reconfigure`, then `plan -lock=false`** for each root, from the branch, only after Step 4 passed. The moved `.terraform` folders still name the old keys. Never use `-migrate-state`: it would bypass the checked copy. Expected:

| Root | Plan |
|---|---|
| `data`, `workers`, `monitoring` | No changes |
| `gke` | 0 to add, 4 to change, 0 to destroy: only `documentation` of the four alert policies |

  `google_container_cluster.this` must not appear. Differences recorded in Task 1's baseline are allowed. Anything else stops the work.
- [ ] **Step 7:** `bash scripts/gke/check-overlay.sh`. Expected: it passes against the new keys.
- [ ] **Step 8: Post the plan summary** on PR 2, without account values.

### Task 10: Merge, apply and clean up

- [ ] **Step 1: The owner merges PR 2.** Watch "GKE Release". Expected: green. The old "v2 GKE Release" workflow does not run.
- [ ] **Step 2: Apply the alert text:** `bash scripts/gke/apply.sh`, by the owner or after their explicit yes. Check first that the plan is still the one in Task 9.
- [ ] **Step 3: Plan every root again.** Expected: no changes anywhere, including `gke`.
- [ ] **Step 4: Check production:** `/health` on the API, the web app, 2 pods running, all dashboard panels, four alert policies on.
- [ ] **Step 5: List leftover gitignored files** in the old folders (`terraform.tfvars`, `tfplan`, `github-token.auto.tfvars`, `backend.hcl`, provider caches) for the owner. v1's go to `terraform/legacy/`. Delete the rest only after a yes.
- [ ] **Step 6: Record the result** in `docs/gke.md` and update the project memory.
- [ ] **Step 7: A week later,** with the owner's yes, delete the four old state objects. The bucket is versioned, so check that the versions remain.

**Rollback.** Before Task 10, Step 2: revert PR 2, and the old keys are still current. After it: copy the new states back over the old keys, then revert.
