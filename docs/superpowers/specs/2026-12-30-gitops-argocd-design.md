# GitOps for the GKE stack with Argo CD

Date: 2026-12-30. Status: approved by the owner on 2026-12-30; "Losing the whole cluster" and stage 5 were added afterwards, at the owner's question.

## Why

The owner runs Cashight on Kubernetes to practise what their company uses, and the company deploys with Argo CD. The practice should be real: production releases, rollbacks, drift and upgrades, not a demo. It also closes two gaps in today's setup: no branch records exactly what runs, and nothing notices or undoes a manual change in the cluster.

## Goals

- Git holds the exact desired state of the API on each cluster, and Argo CD applies it.
- A manual change to a managed object is undone without anyone acting.
- A failed release still restores the previous API and Lambda versions by itself.
- The release workflow cannot write to the cluster.
- The owner can use the Argo CD UI and CLI, projects, sync history and notifications.
- Google spend stays under $65 a month.

## Non-goals

- Moving the Lambdas, the web app or Terraform to GitOps. The release keeps pushing them.
- ApplicationSets, app-of-apps, SSO and Argo Rollouts. Each is a possible later project, depending on what the company uses.
- A staging environment, or a public Argo CD address.
- Argo CD's Prometheus metrics. Google bills for collecting them.

## Must not happen

- An outage, or a load balancer that is deleted and created again, while Argo CD takes over.
- A release that reports success while the cluster runs something else.
- Two writers in conflict: self-heal on while something else still changes the same objects.
- A password or token in Git, in Terraform state or in a workflow log.

## Today

- `gke-release.yaml` builds the image, deploys three Lambdas, writes the digest and a per-release ConfigMap name into the runner's copy of `deploy/gke`, runs `kubectl apply -k` on each cluster, checks it, then publishes the web app. The digest committed on `main` is a placeholder.
- On failure, `rollback.sh` runs `kubectl rollout undo` and moves the Lambda aliases back.
- On 2026-12-30, `kubectl diff` for the Deployment and ConfigMap showed only the values a release fills in. Stage 2 checks every object.
- Google costs about $40.77 a month, measured in mid-December.

## Approaches

| | Approach | For | Against |
|---|---|---|---|
| **A (chosen)** | Full Argo CD on `cashight-gke` | Closest to company use; real releases | About $17 a month; needs a higher budget |
| B | Argo CD Core on `cashight-gke` | About $12 a month | No Argo CD permissions, API, SSO or notifications |
| C | Full Argo CD on a local cluster | Free, no production risk | No real releases, rollbacks or upgrades |

Flux was compared first. It is lighter (about $8 to $10 a month), but it is not what the company uses. The owner chose A on 2026-12-30 and agreed to raise the Google budget from $55 to $65.

## Design

### Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../diagrams/gitops/gitops-architecture-dark.png">
  <img alt="GitHub Actions builds the image, pushes it to Artifact Registry, deploys the Lambdas and web app to AWS, and writes a commit to the deploy branch. Argo CD, inside the cluster, reads that branch and syncs cashight-api. GitHub Actions only reads status from the cluster. The owner reaches Argo CD by port-forward." src="../../diagrams/gitops/gitops-architecture.png">
</picture>

### Comparing with Git (added 2026-12-30, found in stage 2)

- The API server does the comparing (`ServerSideDiff=true`). Argo CD's own comparison would for ever report the defaults Kubernetes adds inside the lists of the Gateway and the HTTPRoutes.
- One field is ignored, also when syncing: the Service annotation `cloud.google.com/neg`, which GKE's Gateway controller replaces within seconds of every apply. Otherwise the application would never be `Synced`, every release would time out, and self-heal would fight Google's controller.

### The deploy branch

- A branch `deploy` in this repository holds `clusters/<name>/manifests.yaml`: the finished output of `kubectl kustomize` for that cluster, with the real digest and ConfigMap name. People still edit `deploy/gke` on `main`, by pull request.
- Finished files, not Kustomize sources, for two reasons. A commit shows exactly what changes in the cluster. And each cluster has its own copy, so a release can still go to one cluster at a time, the live one first.
- One commit per cluster per release. Its message names the `main` commit and the workflow run.
- Only the release workflow writes to it, with the workflow's own GitHub token (`contents: write` on the deploy job only). A ruleset blocks deletion and force-pushes. `main` stays protected by its own ruleset.
- The repository is public, so Argo CD reads it without a credential. Nothing in the files is secret: the same values are already on `main`.

### Argo CD on the cluster

- Installed by Terraform in `terraform/cluster`, so a new cluster comes with it. Two Helm releases, versions pinned: `argo-cd`, then `argocd-apps` for the project and the application, which need the first one's CRDs. On 2026-12-30 the charts are 10.20.14 (Argo CD 3.6.7) and 2.0.10.
- Runs in namespace `argocd` with explicit pod sizes. Without them Autopilot would use its defaults, about $200 a month.

| Part | CPU | Memory | $/month |
|---|---:|---:|---:|
| Application controller | 100m | 512Mi | 6.28 |
| Repo server | 50m | 256Mi | 3.17 |
| Server (UI and API) | 50m | 128Mi | 2.61 |
| Notifications | 50m | 128Mi | 2.61 |
| Redis | 50m | 64Mi | 2.33 |
| **Total** | | | **17.00** |

- These sizes are estimates. Memory limits are twice the requests, and stage 2 measures real use. Dex and the ApplicationSet controller are off.
- **Access.** No public address: `kubectl port-forward`. (Changed the same day: a name behind Google sign-in, approved in [`2026-12-30-argocd-domain-design.md`](./2026-12-30-argocd-domain-design.md).) The generated admin password is replaced, kept in the owner's password manager, and its initial Secret deleted.
- **Rights.** Argo CD may read the whole cluster but write only in `cashight` and `argocd`; the chart's default is full cluster admin. The project `cashight` allows only this repository, only the `cashight` namespace and only the kinds in `deploy/gke/base`. Network policies are on.
- **Terraform keeps** the namespace, its LimitRange and all RBAC. Argo CD owns only what is in `manifests.yaml`.

### The application

- One application, `cashight`, reading `clusters/<name>` on the `deploy` branch.
- It checks Git every 60 seconds with no random delay (the default is 120 to 180).
- Final settings: automatic sync, self-heal, prune, and prune last. Prune last keeps the old ConfigMap until the new pods are healthy, and replaces `prune-config.sh`.

### A release

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../diagrams/gitops/gitops-release-flow-dark.png">
  <img alt="Six steps: build and deploy workers, release commit, sync, rolling update, verify, publish the web app. If verification fails, the workflow reverts the commit, Argo CD syncs back, and the previous version serves." src="../../diagrams/gitops/gitops-release-flow.png">
</picture>

1. Build the image and deploy the Lambdas, as today. Record the `deploy` branch head and the Lambda versions.
2. Render the live cluster's file and push the commit. If nothing changed (a re-run), skip the push and continue.
3. Wait until Argo CD reports that exact commit as synced, successful and healthy. "Healthy" alone is not enough, because it can describe the previous commit.
4. Run today's checks unchanged: the new pod-template hash on `/health` 12 times in a row, then the API smoke tests. Repeat steps 2 to 4 for any other cluster.
5. Publish the web app.

Argo CD's polling adds up to about a minute to each cluster.

### Rollback

- **Failed release:** the workflow reverts its commits on `deploy`, waits until Argo CD has synced the revert and `/health` reports the previous version, moves the Lambda aliases back, and ends as failed. The Lambda step runs even if the API step fails.
- **Bad release that passed its checks:** revert on `main` by pull request, as today.
- **Argo CD itself is down:** the running API is not affected. The release times out and fails, and the old version keeps serving. In an emergency the owner turns automatic sync off on the application, uses `kubectl`, then turns it on again. `docs/gke.md` gets the exact commands.

### Losing the whole cluster

Argo CD goes down with the cluster it runs in, so it is never needed to get the cluster back.

| What is broken | What still works | What to do |
|---|---|---|
| Argo CD only | The API, `kubectl`, the Google console | Apply `terraform/cluster` again; use `kubectl` meanwhile |
| The nodes or the API, but the control plane answers | `kubectl`, the Google console | Repair, or replace the cluster |
| The whole cluster | Git, the image registry, Terraform state, all data on AWS, the web app's pages | Build `<new>`, release to it, `switch-cluster.sh <new> --emergency` |
| The whole region `asia-southeast1` | Git, Terraform state, data on AWS | **Not covered.** The image registry is in that region too. Accepted for a personal app |

- Nothing in the cluster needs a backup. Argo CD's settings are in Terraform and its desired state is in Git. Only the admin password and the email secret are put back by hand.
- From the times recorded on 2026-12-28 (build 8 minutes, certificate 5 to 40, first release 14), expect roughly 30 to 65 minutes without the API.
- **Gap found:** a release deploys to every folder in `deploy/gke/clusters`, so it would fail on the lost cluster. The recovery pull request must add `<new>` and remove the lost one together. A runbook, `docs/runbooks/gke-cluster-lost.md`, gives the steps, and stage 5 tries them.
- A folder that leaves `main` is never deleted from `deploy` by the release. Otherwise Argo CD on a cluster that still runs would see its application emptied.

A second, always-on management cluster would remove the shared failure, but adds about $73 a month and can fail as well.

### Rights of the release workflow

At the end it keeps only read access: the `view` role in `cashight`, read on the Gateway kinds, and read on applications in `argocd`. Its `edit` binding and Gateway write rules are removed.

### Notifications

Argo CD emails the owner when a sync fails, or when the application becomes degraded or unknown. It sends through Gmail with an app password, which the owner puts into the cluster by hand, like the Grafana key. GitHub's own failure emails and the API-down alert stay.

### Scripts that must change

| Script | Change |
|---|---|
| `release-clusters.sh` | Commit, wait for Argo CD and revert, instead of `kubectl apply` and undo |
| `rollback.sh`, `record-revision.sh` | API part replaced by the Git revert; Lambda part stays |
| `prune-config.sh` | Deleted; Argo CD prunes |
| `apply-cluster.sh` | It refuses every plan that destroys something. New option `--allow-destroy <address>` for the exact objects a stage removes |
| `delete-load-balancer.sh` | Delete the application first (its objects stay), or self-heal recreates the Gateway while it is being deleted |
| Comments, `docs/gke.md`, migration runbook, README | Describe the new flow; the README's release diagram is replaced |

## Stages

Each stage is its own pull request. The owner merges it and approves each apply. A stage starts only when the one before it is proven.

| Stage | What changes | Proven when | Way back |
|---|---|---|---|
| 1. Install | Budget to $65; Argo CD and its project, with no application | UI opens by port-forward; all pods stay up for a day | Remove the Helm releases |
| 2. Observe | `deploy` branch seeded from the live release; application on manual sync. Releases still use `kubectl`, then record their result on `deploy` | Two releases show no difference except Argo CD's own tracking annotation; memory measured | Delete the application; its objects stay |
| 3. Switch | The owner makes one manual sync. Automatic sync with prune on; then the workflow releases through Git; then self-heal | One good release, one failed on purpose, and one manual change undone | Automatic sync off, revert the workflow |
| 4. Lock down | Workflow loses write access; notifications on; docs updated | A release passes with read-only rights; a test email arrives | Restore the binding |
| 5. Recovery drill | A temporary cluster `cashight-gke-2` is built from Terraform and Git, checked, and deleted the same day. Users stay on `cashight-gke` | Its Argo CD deploys the API without a manual step; the time is written in the runbook | Delete the temporary cluster |

- In stage 3 self-heal comes last, so there are never two writers in conflict. Prune comes with automatic sync: every release leaves the previous ConfigMap behind, and until that is gone the application is not `Synced`.
- The failed release uses a new `drill` option when the workflow is started by hand. It gives the pods an extra annotation, so that a new version really rolls out, and fails the checks on purpose once it is live.
- ConfigMaps left from before Argo CD are not tracked by it. They are deleted once, by hand, in stage 3.

## Cost

| | $/month |
|---|---:|
| Google today | 40.77 |
| Argo CD, estimated | 17.00 |
| **Total** | **about 58** |

- The budget becomes 1,679,000 VND, which is $65 at the rate used for the current one. The review line moves from $45 to $60: above it, reduce sizes or turn parts off.
- The Google welcome credit covers this until 2027-03-02, if it lasts. Compare the real cost with this table after seven full days, and again before that date.

## Tests

- Script tests, written first, for: render and commit, nothing to commit, waiting for the exact commit, timeout, revert, and one cluster failing after another passed.
- Terraform tests for: pinned versions, every container having requests, no cluster-wide write access, project limits, and the workflow's final read-only rights.
- `check-manifests.sh` and `check-overlay.sh` keep checking `deploy/gke` on `main`. `check-release-triggers.sh` also confirms that a push to `deploy` starts no workflow.

## Decided by the owner

Argo CD, full version, on the production cluster; a $65 Google budget; new diagrams for the process.

## Proposed here, for the owner to check

- The `deploy` branch is in this repository, not in a second one.
- It holds finished manifests, not Kustomize sources.
- Email through a Gmail app password for notifications.
- $60 as the new review line.

## Left to the builder

Chart values and Helm provider wiring, script names, timeouts, commit message format, and how stage 2 seeds the branch. If Argo CD cannot run with the reduced rights above, stop and ask the owner instead of granting cluster admin.
