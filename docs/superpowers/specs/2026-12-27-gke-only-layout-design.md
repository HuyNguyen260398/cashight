# GKE-only repository layout: design

Status: waiting for the owner's approval, 2026-12-27.

## Intent

GKE is Cashight's only infrastructure. The repository should show that: one set of production folders, no `v2` in any name, and no code from earlier stacks mixed in. This is project 1 of 2. Project 2 replaces the cluster `cashight-v2-gke` with `cashight-gke` and is outlined at the end; it gets its own design.

## Goals

- Production Terraform, scripts, manifests, workflow and runbook have plain names.
- v1 (the serverless app) lives in `terraform/legacy/` and can still be brought back.
- The EKS code is gone from `main`; Git keeps it.
- Production does not change, apart from the text in the alert emails.

## Non-goals

- Renaming anything live in Google Cloud or AWS, including labels and tags. Project 2 does that.
- Renaming the `cashight-gcp-*` queues, buckets and workers. They have no `v2`.
- Editing past designs and plans in `docs/superpowers/`. They are a dated record and keep the old names.
- Changing application code.

## Must not happen

- A Terraform apply against an empty state. A renamed state key without its state would plan to create production a second time.
- Any production resource replaced or destroyed.
- Loss of a gitignored `terraform.tfvars`, or a secret committed while moving files.

## Approaches

| Approach | Trade-off |
|---|---|
| **A. New folders and new state keys, no live renames** | Clean everywhere in the repository. Needs one careful copy of four state files. **Chosen** |
| B. New folders, old state keys | No state work, but `v2` stays in every `backend.tf` and remote state reader |
| C. Tidy the repository and replace the cluster in one step | One project, but a layout mistake and a production move could fail together |

The owner chose to do the layout first and the cluster second, to move v1 to `terraform/legacy/`, and to delete the EKS code.

## Target layout

| Today | After |
|---|---|
| `terraform/shared` | unchanged |
| `terraform/v2-gke-data` | `terraform/data` |
| `terraform/v2-gke` | `terraform/gke` |
| `terraform/v2-workers` | `terraform/workers` |
| `terraform/v2-gke-grafana` | `terraform/monitoring` |
| `terraform/*.tf`, `terraform/tests`, `SETUP.md` (v1) | `terraform/legacy/` |
| `terraform/modules/cashight_api_access` | unchanged; the only module kept |
| `deploy/cashight/overlays/v2-gke` | `deploy/gke` |
| `scripts/v2-gke`, `scripts/v2-workers` | `scripts/gke` |
| `record-revision.sh`, `rollback.sh`, `version-release.sh`, `wait-revision.sh`, `prune-config.sh` in `scripts/v2-minimal` | `scripts/gke` |
| `pin-image.sh`, `mint-smoke-token.sh`, `check-gke-manifests.sh`, `check-release-triggers.sh` in `scripts/platform` | `scripts/gke` |
| `.github/workflows/v2-gke-release.yaml` ("v2 GKE Release") | `gke-release.yaml` ("GKE Release") |
| `.github/workflows/platform-ci.yaml` | `gke-ci.yaml`: production manifests, release triggers, shellcheck, the module's test |
| `docs/v2-gke.md` | `docs/gke.md` |

`scripts/gke/check-overlay.sh` keeps its name; the EKS `scripts/platform/check-overlay.sh` is deleted. Tests under `scripts/__tests__` are renamed with what they test. Tests of a kept script stay even when their file is named after a retired stack.

## Deleted

- **Terraform:** `v2`, `v2-minimal`, `platform`, `platform-base`, `grafana`, `modules/platform_*`, and seven empty placeholder modules (`api`, `auth`, `cicd`, `compute`, `data`, `edge`, `observability`).
- **Manifests:** `deploy/platform`, `deploy/workloads`, `deploy/cashight/base`, and overlays `v2` and `v2-minimal`.
- **Scripts and their tests:** what is left of `scripts/platform` and `scripts/v2-minimal`, `scripts/v2`, and `scripts/local/telemetry-{drill,audit}.ts`, which only exercise the EKS collector. The telemetry code inside the app stays.
- **Docs:** `platform.md`, `v2-minimal.md`, `v2-resources.md`, `observability.md`.

Before the deletion merges, tag the last commit that has the code: `archive/eks`. Also confirm from the state files that none of the five EKS roots still holds a resource.

## State move

Each production root except `shared` gets a key that matches its folder: `cashight/data`, `cashight/gke`, `cashight/workers`, `cashight/monitoring` (each `/terraform.tfstate`). `shared` and v1 keep theirs.

1. Pause applies. Nothing else writes these states: CI never applies these roots.
2. Copy each state object to its new key with the same KMS key. The old object stays.
3. Check that lineage, serial and resource count match.
4. From the branch, `init` and `plan` each root. Continue only on the expected result below.
5. Merge. Delete the old objects after a week, with the owner's go-ahead.

Rollback until then: use the old keys, provided nothing was applied through the new ones.

**Expected plans:** no changes in `data`, `workers`, `monitoring` and `shared`. In `gke`, only the alert policies' text changes in place, because it names the runbook and manifest paths. Anything else stops the work.

`gke` also sets `enable_metrics = true`, which is what Autopilot already runs and does not bill. That removes the permanent difference, so applying the alert text cannot start another cluster update.

## v1 in `terraform/legacy/`

The code moves as is, with its state key. `infrastructure-deploy.yaml` offers `terraform/legacy` and `terraform/shared`, with `terraform/shared` as the default so that v1 is never the accidental choice. `application-deploy.yaml` stays dispatch-only. `docs/v1-bring-back.md` gets the new paths.

## Delivery

| PR | Content | Live effect |
|---|---|---|
| 1 | Move the shared release scripts, delete the EKS code, move v1 to `legacy/` | A normal release runs, from the moved scripts |
| 2 | Rename the production folders, workflow, manifests and docs; new state keys | A normal release runs; then the owner applies the alert text |

PR 2 starts after PR 1's release passes. Merging either PR rolls the API pods as any release does.

Local gitignored files: `terraform.tfvars` files for kept roots move with their folder. Leftover plans, provider caches and variable files of the EKS roots are listed for the owner, and deleted only after a yes.

## Done when

- `git grep -i v2` outside `docs/superpowers/`, `docs/plans/` and `terraform/legacy/` finds only live resource names, labels and tags that project 2 replaces, and unrelated uses such as API versions.
- All tests and CI checks pass, and a release passes after each PR.
- The plans match the expected result, before and after the state move.
- `CLAUDE.md`, `README.md` and `docs/codebase/` name the new paths.

## Project 2 outline: `cashight-gke`

Side by side, as the owner chose: build the new cluster with its own network, address, certificate map and identities, deploy and test it, switch DNS, then delete the old one. All data stays on AWS. Expect about $4 a day before credits while both run.

It delivers **`docs/runbooks/gke-cluster-migration.md`**, written before the move and followed during it:

- prerequisites, and what to check first;
- building and testing the new cluster without touching live traffic;
- the DNS switch, and how to confirm users are on the new cluster;
- rollback at each stage, and the point after which there is none;
- pointing releases, the dashboard and the alerts at the new cluster;
- deleting the old cluster and checking the bill;
- a record of the real run: times, results and surprises.

The remaining `v2` names (cluster, network, address, certificate map, service account, IAM role, budget, labels and tags) go in project 2.
