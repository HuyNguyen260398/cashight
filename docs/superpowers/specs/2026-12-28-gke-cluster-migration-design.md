# Replace the cluster: `cashight-v2-gke` → `cashight-gke`

Date: 2026-12-28. Status: reviewed, waiting for the owner's approval. This is project 2 of 2; project 1 was [`2026-12-27-gke-only-layout-design.md`](./2026-12-27-gke-only-layout-design.md).

## Why

GKE is Cashight's only infrastructure, but its cluster still carries the name of a retired experiment. Google cannot rename a cluster, so it has to be replaced. The owner also wants a runbook that can guide a later cluster move, if one is ever needed.

## Goals

- Production runs on `cashight-gke`, and no live resource has `v2` in its name, label or tag.
- Users notice nothing.
- `docs/runbooks/gke-cluster-migration.md` exists before the move, is followed during it, and is corrected from what really happened.
- A cluster can be built or deleted without touching the web app, sign-in or releases.

## Non-goals

- Application changes, or a new Region, machine size, pod count or Google project.
- Renaming the `cashight-gcp-*` queues, buckets, workers, alerts and sign-in client. They have no `v2`.
- Automating a future migration end to end. The runbook and small scripts are enough.
- Moving any data. It all stays on AWS.

## Must not happen

- An outage, or a lost or duplicated statement.
- Any change to the CloudFront distribution, web app bucket, web app certificate, Cognito client, image registry or GitHub identity pool, other than labels and tags.
- A release that updates only one of two running clusters and reports success.
- Two clusters still running, and billed, after the move. See "Stop dates".

## Today

- `terraform/gke` (state `cashight/gke/terraform.tfstate`) holds the cluster and its network, IP address, certificate and API role, together with the web app, sign-in client, registry, release identities, DNS, alerts and budget.
- The API keeps nothing in the cluster. Table, buckets and queues are on AWS and are already shared safely by several pods.
- `api.cashight.nghuy.link` is an A record with a TTL of 60 seconds. The web app is on CloudFront and is not affected by the switch.
- The release workflow, `deploy/gke`, the dashboard and several scripts name the old cluster.

## Approaches

| | Approach | For | Against |
|---|---|---|---|
| **A (chosen)** | The cluster gets its own Terraform folder, `terraform/cluster` | Building or deleting a cluster cannot reach the web app or sign-in; the next move repeats the same steps | One more folder to apply; a few values are shared between folders |
| B | A cluster module used twice inside `terraform/gke` | One folder; the switch is one line | The live cluster must be moved inside the state first; every apply covers both clusters and the web app |
| C | Temporary duplicate code in `terraform/gke` | Least new structure | Leaves cleanup behind; a later move starts from scratch |

The owner chose A on 2026-12-28.

## Design

### Who owns what

| `terraform/cluster` (one state per cluster) | `terraform/gke` (stays) |
|---|---|
| Network and subnet | Web app: bucket, CloudFront, certificate |
| Cluster, and its machine account with two grants | Cognito client, image registry |
| Static IP, TLS policy, certificate, certificate map | GitHub identity pool, release accounts (Google and AWS) |
| | `api` and `app` DNS records; the certificate approval for `api` and its Route 53 record |
| AWS OIDC provider and API role | Uptime check, alerts, budget |
| Namespace, limits and the release's in-cluster rights | The API's BigQuery access, which is per project, not per cluster |

- `terraform/cluster` takes `cluster_name` and derives every other name from it. Its state key is `cashight/cluster/<cluster_name>/terraform.tfstate`, passed at `init`. `scripts/gke/apply-cluster.sh <cluster_name>` sets the key and a separate working directory per cluster, so one cluster's plan can never run against another's state. It refuses a name that has no committed `terraform/cluster/clusters/<cluster_name>.tfvars`.
- It reads the release account's email from `terraform/gke`'s state. `terraform/gke` reads nothing from its state: it looks up the live cluster's IP address by name. That avoids a circle.
- The old cluster never moves to the new folder. It stays in `terraform/gke` until it is deleted.

### Names

| Today | New |
|---|---|
| Cluster, network, subnet, certificate map `cashight-v2-gke` | `cashight-gke` |
| IP address, TLS policy, map entry, API role `cashight-v2-gke-api`; certificate `cashight-v2-gke-api-main` | `cashight-gke-api` |
| Google release account `cashight-v2-gke-ci` | `cashight-gke-ci` |
| Machines run as the project's default account | `cashight-gke-nodes` |
| Google budget `cashight-v2-gke` | `cashight-gke` (in place) |
| Labels and tags `v2-gke`, `v2-gke-data`, `v2-workers` | `gke`, `gke-data`, `gke-workers` (in place) |

Cost reports filtered by the old tag values stop at the date of the change; `docs/gke.md` records it.

### The new cluster

Same settings as today's: Autopilot, `asia-southeast1`, `REGULAR` channel, DNS-only control plane, system metrics only, same address ranges in its own network. One difference: its machines run as `cashight-gke-nodes`, with only `roles/container.defaultNodeServiceAccount` and read access to the image registry. An existing Autopilot cluster cannot change this, a new one can.

### Certificate

Google's default DNS approval uses one fixed record name per domain, so a second approval for `api.cashight.nghuy.link` could clash with the first. The new approval uses the `PER_PROJECT_RECORD` type, which has its own record name.

**The approval outlives clusters.** Google describes that record as specific to the project, so two clusters could not safely own one each. One approval, `cashight-gke-api`, and its record live in `terraform/gke`. Each cluster has only its own certificate, map and entry, and deleting a cluster never touches the approval that the live certificate needs for renewal.

**This is checked first, before any other work.** By hand: create the new approval and its record beside the live one, then two certificates that both use it, as two clusters would. Wait for both to be `ACTIVE`, confirm the live certificate is untouched, then delete everything created. If any of this fails, stop and ask the owner. The only known alternative keeps the old approval, and with it one `v2` name.

### Manifests

```
deploy/gke/base/                      everything shared
deploy/gke/clusters/cashight-v2-gke/  four values: certificate map, IP name, TLS policy, API role
deploy/gke/clusters/cashight-gke/     the same four
```

**The folders under `clusters/` are the list of clusters a release deploys to.** Adding one starts deployments; removing one stops them. The rendered manifests for the old cluster must not change when the split is made.

### Releases

One job, so that success means every listed cluster is good:

1. Record the state of every cluster and of the Lambdas.
2. Deploy the Lambdas once.
3. For each cluster: apply, wait for the rollout, wait for `/health` to report the new revision, run the API smoke tests. `api-endpoint.sh` already connects straight to a cluster that DNS does not point at.
4. On any failure, roll back every cluster and the Lambdas.
5. Deploy the web app only after every cluster passed.

- **Smoke tests and the Cost Explorer cache:** the test expects its first query to come from AWS. Both clusters share that cache for 5 minutes, so a second run would fail and roll back a good release. The live cluster gets the full test; the other accepts a cached first answer.
- **Accounts:** the release moves to `cashight-gke-ci` while the old account still exists. Both clusters accept the new account before the repository variable `GKE_CI_SERVICE_ACCOUNT` changes. The old account is removed with the old cluster.

### The switch

`terraform/gke` gets a required variable `live_cluster`, set in the local `terraform.tfvars` next to `dns_live`. It has no default, so a missing value stops the apply instead of moving traffic.

`scripts/gke/switch-cluster.sh <cluster_name> [--check]`:

- **Refuses unless** the target's certificate is `ACTIVE`; `/health` through its IP is ok and reports the revision deployed there; the latest release is green; both clusters run the same commit; and the saved plan changes only the API's A record.
- **Then** sets `live_cluster`, applies that plan, waits for DNS and runs the unauthenticated smoke tests.
- Going back is the same command with the old name.

Users holding the old address keep being served, because the old cluster keeps running.

### Alerts and dashboard

The pod alerts and the dashboard match both cluster names from before the switch until the old cluster is deleted, then only `cashight-gke`. The uptime check follows the hostname, and the 5xx alert covers the whole project, so neither changes.

### Deleting the old cluster

`teardown.sh` destroys all of `terraform/gke` and must not be used. The steps:

1. Remove `deploy/gke/clusters/cashight-v2-gke`, so releases stop deploying there.
2. Refuse if DNS still points at it. Delete its Gateway, routes and Service; wait until its IP is free and its load balancer backends are gone. The check must look only at the old cluster's network, because the new cluster's backends have similar names.
3. Lift deletion protection with its own apply, while the old cluster's code still exists. The plan may change only that setting. Without this step Google's provider refuses the deletion halfway through step 4.
4. Merge the change that removes the old cluster's code, then apply it. The Kubernetes objects are forgotten rather than destroyed one by one, because they go with the cluster and their connection goes with it too. **The plan may destroy only an exact, written list:** old network, subnet, cluster, IP, TLS policy, certificate, map, entry, approval, its DNS record, OIDC provider, API role and its policy, release account and its grants, and the default account's two grants. Anything else stops the work.
5. Turn `teardown.sh` into `delete-cluster.sh`, which deletes one `terraform/cluster` cluster and refuses the live one. `docs/gke.md` describes removing the rest of the stack by hand.

Today the same setting also decides whether Terraform may empty the web app bucket (`force_destroy` in `frontend.tf`). Stage 1 separates the two and fixes the bucket's to `false`, so lifting the cluster's protection cannot expose the web app.

The owner approves the deletion before step 1. Step 2 is the point of no return: after it, the old cluster can no longer serve users.

The resource that keeps the default account without Editor stays.

## Stages

Each stage ends in a working production. Terraform is applied only from merged code, and each apply shows its plan first.

| Stage | Work | Owner's part | Way back |
|---|---|---|---|
| 1 Prepare | Certificate check; runbook; PR for `terraform/cluster`, the scripts, the manifest split and the bucket's own protection; `live_cluster` set to the old cluster | Merge | Revert |
| 2 Build | Create the certificate approval and the new release account and let the old cluster accept it; create `cashight-gke` | **Approve the build** | Delete the new cluster |
| 3 Test | PR adding `clusters/cashight-gke` and the two-cluster release; that release tests the new cluster through its IP; identity proof; alerts and dashboard cover both | Merge | Remove the folder |
| 4 Switch | `switch-cluster.sh cashight-gke` | **Approve the switch**; sign in and upload one statement | Switch back: about a minute, plus caches |
| 5 Soak | 7 days, with at least one release | Use the app as usual | Switch back |
| 6 Delete | The steps above; rename labels, tags and budget; finish the runbook | **Approve the deletion**; merge | None: a new cluster must be built |

**The soak passes when,** over 7 days, the uptime check has no failure in more than one region at once, no pod restarted unexpectedly, no 5xx is left unexplained, one release passed on both clusters, and the owner's sign-in and upload worked. A failure with a cause in the new cluster means switching back and starting the 7 days again after the fix.

### Stop dates

- Build after the bill check of 2027-01-02.
- If the switch has not happened 7 days after the build, or the old cluster still runs 14 days after the switch, stop and ask the owner which cluster to delete.
- Finish before the welcome credit ends on 2027-03-02.

## Cost

The second cluster adds about $4 a day before credits: $2.40 for its fee, as Google's free credit covers about one cluster, and the rest for pods and load balancer. Nine days is about $36. Afterwards the cost returns to about $41 a month.

## Runbook

`docs/runbooks/gke-cluster-migration.md` uses `<old>` and `<new>` for the names, so it works for any later move. It covers prerequisites and quotas (SSD: 200 of 500 GB used today, about 400 with two clusters), the stages above with commands and expected output, how to confirm users are on the new cluster, the way back at each stage and the point after which there is none, deletion and the bill check, and a record of this run with times, results and surprises. One-time steps, such as removing the old cluster from `terraform/gke`, go in their own section.

## Testing

- `terraform test` for both folders: names come from `cluster_name`, the API role trusts one issuer, subject and audience, the machine account has exactly two grants, `live_cluster` is required, and the web app bucket can never be emptied by Terraform.
- Script tests with fake `gcloud`, `kubectl`, `terraform` and `aws`, as today: `switch-cluster.sh` refuses each bad condition and any extra plan change; `apply-cluster.sh` never mixes states; deletion refuses the live cluster and ignores the other cluster's backends.
- Release tests: every folder under `clusters/` is deployed, and one cluster's failure rolls back all.
- The layout test's list of allowed `v2` names becomes empty at the end.

## Done when

- `api.cashight.nghuy.link` is served by `cashight-gke`, and `gcloud container clusters list` shows only that cluster.
- No live Google or AWS resource of this stack has `v2` in its name, label or tag, and the code has none outside dated documents and `terraform/legacy`.
- `terraform/data`, `gke`, `cluster`, `workers`, `monitoring` and `shared` plan with no changes, and a release has passed on the single cluster.
- The runbook holds the record of the real run, and a bill check a week after the deletion shows one cluster.

## Left to the builder

How the PRs are divided within a stage, script internals, test names, the exact Terraform for forgetting the old Kubernetes objects, and whether the release loops in the workflow or in a script.
