# Runbook: replace the GKE cluster

Moves production from one GKE cluster to a new one, side by side, without downtime. If the cluster is already broken or gone, follow [the recovery runbook](./gke-cluster-lost.md) instead. Use it when a cluster must be replaced rather than changed: Google cannot rename a cluster, and some settings are fixed when it is created.

Replace `<old>` and `<new>` in every command with the two cluster names. The next name after `cashight-gke` is `cashight-gke-2`.

The steps that only the first move needs (`cashight-v2-gke` to `cashight-gke`) are in [This move only](#this-move-only). Its times and surprises are in [Record](#record).

## How it works

- A cluster and everything that goes with it (network, IP address, certificate, AWS role, namespace) is one Terraform state, made by `terraform/cluster`. The web app, sign-in, image registry, DNS and alerts are in `terraform/gke` and are not touched.
- The cluster stores nothing. All data is on AWS, and both clusters use it at the same time.
- The folders in `deploy/gke/clusters` are the list of clusters a release deploys to. A release passes on all of them, or is rolled back on all of them. It commits each cluster's manifests to the branch `deploy`, and the Argo CD on that cluster applies them; a rollback is one more commit there ([`gke.md` §4](../gke.md#4-deploy-and-how-the-gate-works)).
- Users move when one DNS record changes: `api.cashight.nghuy.link`, with a TTL of 60 seconds.
- If Argo CD's name is live, `argocd.cashight.nghuy.link` moves in the same step. Set `argocd_public = true` in the new cluster's `.tfvars` before the switch, and check it with `bash scripts/gke/check-argocd-access.sh <its address>` (`gcloud compute addresses describe <new>-argocd --global --project cashight --format 'value(address)'`). Without that the name leads nowhere after the switch; the tunnel still works on both clusters.

| Stage | Result | Needs the owner's yes | Way back |
|---|---|---|---|
| 1. Prepare | Nothing changed yet | | |
| 2. Build | `<new>` runs, empty | **Build** (costs about $4 a day) | `delete-cluster.sh` |
| 3. Test | Releases go to both; users on `<old>` | Merge | Remove the folder |
| 4. Switch | Users on `<new>` | **Switch** | Switch back, about a minute |
| 5. Soak | 7 days without a problem | | Switch back |
| 6. Delete | Only `<new>` is left | **Delete** | **None** |

**Stop dates.** Ask the owner which cluster to delete if the switch has not happened 7 days after the build, or if `<old>` still runs 14 days after the switch. Two clusters cost about $4 a day more than one.

## 1. Prepare

Every command runs from the repository root on `main`, with both clouds' credentials ([`gke.md`](../gke.md)) and `gh` signed in.

1. **Check the quotas.** A second cluster needs one network, one static address and at least 500 GB of free SSD. Each node has a 100 GB disk: a cluster runs on two or three nodes, and a release can need one more in each cluster:

   ```bash
   gcloud compute regions describe asia-southeast1 --project cashight --format json |
     jq -r '.quotas[] | select(.metric | test("^(SSD_TOTAL_GB|IN_USE_ADDRESSES)$")) | "\(.metric) \(.usage)/\(.limit)"'
   gcloud compute project-info describe --project cashight --format json |
     jq -r '.quotas[] | select(.metric | test("^(NETWORKS|STATIC_ADDRESSES|SSL_POLICIES)$")) | "\(.metric) \(.usage)/\(.limit)"'
   ```

   On 2026-12-28, with one cluster: SSD 200 of 500 GB, networks 2 of 5, static addresses 1 of 8, addresses in use 2 of 8.

   **500 GB of SSD is too little for two clusters.** On 2026-12-28 they reached it with five nodes, and a release could not add a sixth (`Quota 'SSD_TOTAL_GB' exceeded`, shown in the console as "Can't scale up due to exceeded quota"). The limit has been 1,000 GB since 2027-01-01, and two clusters used 491 GB that day. To raise it: console, **IAM & Admin → Quotas & System Limits**, where it is called **Total SSD disk reserved (GB)**, region `asia-southeast1`. Wait until the command above shows the new limit. A higher limit costs nothing by itself.

2. **Check that nothing is half done.** The latest release is green, and `terraform/gke` plans no changes:

   ```bash
   gh run list --workflow gke-release.yaml --branch main --limit 1
   terraform -chdir=terraform/gke plan
   ```

3. **Name the cluster** by pull request: add `terraform/cluster/clusters/<new>.tfvars` with `cluster_name` and `project_id`. Do not add the folder in `deploy/gke/clusters` yet: a release would fail on a cluster that does not exist. The owner merges.

## 2. Build

1. **Show the plan.** It changes nothing:

   ```bash
   bash scripts/gke/apply-cluster.sh <new> --plan-only
   ```

   Expected: **only additions, 0 to change, 0 to destroy** (33 with `argocd_public = true`, 32 without, as of 2027-01-01; the first move had 19).

2. **With the owner's yes, build.** This plans again and applies without asking. Note the time: the 7 days start now.

   ```bash
   bash scripts/gke/apply-cluster.sh <new>
   ```

3. **Wait for the certificate.** It must say `ACTIVE`:

   ```bash
   gcloud certificate-manager certificates describe <new>-api \
     --location global --project cashight --format 'value(managed.state)'
   ```

   This can take from 5 to 40 minutes, with no error shown meanwhile. If it stays `PROVISIONING` for longer than an hour, check that the approval's record still exists: `terraform -chdir=terraform/gke plan` must show no changes.

4. **Argo CD is already there,** with automatic sync on. Until stage 3 its application reports an error, because the branch `deploy` has no `clusters/<new>` yet. That is expected. Its `admin` password is new, and it has no login for emails: [set both](./gke-cluster-lost.md#6-put-back-what-is-not-in-git).

5. **Prove the identities.** The API's account can assume its AWS role, and no other account can:

   ```bash
   bash scripts/gke/prove-identity.sh <new>
   ```

**Way back:** `bash scripts/gke/delete-cluster.sh "destroy <new>"`. Users never reached it. It also deletes a cluster whose build stopped halfway, which is what to do when `apply-cluster.sh` fails and then refuses because it would replace something.

## 3. Test

1. **Pull request:**
   - copy `deploy/gke/clusters/<old>` to `deploy/gke/clusters/<new>` and change its four values: certificate map `<new>`; address, TLS policy and AWS role `<new>-api`;
   - name both clusters in `monitored_clusters` (`terraform/gke/variables.tf`) and in the dashboard's queries (`terraform/monitoring`).

   Before pushing:

   ```bash
   bash scripts/gke/check-manifests.sh && bash scripts/gke/check-overlay.sh <new>
   ```

2. **The owner merges.** The release deploys to the live cluster first, then to `<new>`, which it reaches by address. Both must pass. The first deploy to a new cluster is slower: Argo CD syncs there for the first time, and Google starts machines and builds the load balancer.

3. **Look at the new cluster** with credentials in a file of their own, so your usual context stays where it is:

   ```bash
   bash scripts/gke/cluster-credentials.sh <new> /tmp/<new>.kubeconfig
   KUBECONFIG=/tmp/<new>.kubeconfig kubectl -n cashight get pods -o wide
   ```

   Expected: two `cashight-api` pods, `Running`, on different nodes.

4. **Ask it for `/health`** without DNS, and check that it refuses old TLS:

   ```bash
   ip=$(gcloud compute addresses describe <new>-api --global --project cashight --format 'value(address)')
   curl -sS --connect-to "api.cashight.nghuy.link:443:$ip:443" https://api.cashight.nghuy.link/health
   curl -sS --tls-max 1.1 --connect-to "api.cashight.nghuy.link:443:$ip:443" https://api.cashight.nghuy.link/health
   ```

   Expected: `"status":"ok"`, then a TLS error.

5. **Watch both clusters.** Plan, show and, with a yes, apply `terraform/gke` (only the pod alerts' queries change) and `terraform/monitoring` (only the dashboard changes).

**Way back:** remove `deploy/gke/clusters/<new>` by pull request, then delete the cluster as in stage 2.

## 4. Switch

1. **Check.** This changes nothing:

   ```bash
   bash scripts/gke/switch-cluster.sh <new> --check
   ```

   It refuses unless the certificate is `ACTIVE`, `/health` is good, the latest release is green, both clusters run the same version, and the plan only moves the API's DNS record, and Argo CD's if it is live.

2. **With the owner's yes, switch.** Do not merge anything meanwhile.

   ```bash
   bash scripts/gke/switch-cluster.sh <new>
   ```

   It saves `live_cluster` in your local `terraform/gke/terraform.tfvars`, changes the record, waits for DNS and runs the smoke tests. On any other computer that applies `terraform/gke`, change `live_cluster` too, or the next apply there moves users back.

3. **Confirm that users moved.** The answer is the new address, and the new cluster's API logs show requests:

   ```bash
   dig +short api.cashight.nghuy.link
   gcloud logging read 'resource.type="k8s_container" AND resource.labels.cluster_name="<new>" AND jsonPayload.message="request"' \
     --project cashight --freshness 10m --limit 10 --format 'value(timestamp)'
   ```

4. **The owner signs in and uploads one statement.** It must parse and appear.

**Way back, at any time until stage 6:** `bash scripts/gke/switch-cluster.sh <old>`. If `<new>` is broken, or its release failed, that is refused; add `--emergency`:

```bash
bash scripts/gke/switch-cluster.sh <old> --emergency
```

It does not contact `<new>`, and skips the release and version checks. It still checks the certificate and health of `<old>`, and that only those DNS records change. Clients follow within the record's 60 seconds, plus their own caches. Nothing is lost: both clusters use the same data.

If the switch stopped after "Applying the saved plan", run the same command again: it continues.

## 5. Soak

Keep both clusters for 7 days, with at least one release. Continue only if all of this is true:

- the uptime check never failed in more than one region at once;
- no pod restarted unexpectedly;
- every 5xx answer is explained;
- one release passed on both clusters;
- the owner's sign-in and upload worked.

If `<new>` caused a failure: switch back, fix it, and start the 7 days again.

## 6. Delete the old cluster

**Ask the owner for a yes to delete before you start.**

1. **Stop deploying there.** Pull request: delete `deploy/gke/clusters/<old>`. The owner merges, and the release passes on `<new>` alone.

2. > **Point of no return.** After this step `<old>` cannot serve users again. The only way back is to build a new cluster.

   ```bash
   bash scripts/gke/delete-cluster.sh "destroy <old>"
   ```

   It refuses the live cluster and one that releases still deploy to. It deletes the load balancer, waits until its address is free, lifts the deletion protection, and destroys that one state. If it stops halfway, run it again.

3. **Clean up.** Pull request: delete `terraform/cluster/clusters/<old>.tfvars`, and leave only `<new>` in `monitored_clusters` and the dashboard. After the merge, plan, show and apply `terraform/gke` and `terraform/monitoring`.

4. **Check.** Only `<new>` is listed, and production is healthy:

   ```bash
   gcloud container clusters list --project cashight
   curl -sS https://api.cashight.nghuy.link/health
   ```

5. **Check the bill** a week later: one cluster, about $58 a month with Argo CD (estimated) ([`gke.md` §10](../gke.md#10-cost)).

6. **Correct this runbook** from what happened, and fill in the record.

## If something goes wrong

| What you see | What to do |
|---|---|
| A release fails on one cluster | Nothing by hand: one commit on `deploy` took both back. Read the failed step, fix it, and merge again. On the first release to a new cluster there is nothing to go back to, so the failed version stays there; users are not on it |
| Users are on `<new>` and it is broken | `bash scripts/gke/switch-cluster.sh <old> --emergency` |
| A release fails on `<new>` and you need to release now | Remove `deploy/gke/clusters/<new>` by pull request. Only if users are on `<old>` |
| `switch-cluster.sh`: the clusters run different versions | Dispatch the GKE Release workflow and wait until it is green |
| `switch-cluster.sh`: the plan does more than move the record | Someone's change is not applied yet. Apply it by itself with `scripts/gke/apply.sh`, then switch |
| `delete-*.sh`: still there after 900 s | Read the Gateway's events, wait, and run it again |
| Argo CD on `<new>` does not apply the release | `kubectl -n argocd get application cashight`, then its message: `kubectl -n argocd describe application cashight`. Argo CD itself broken: [recovery runbook, Case A](./gke-cluster-lost.md#case-a-only-argo-cd-is-broken) |
| `<old>` or `<new>` is lost during the move | [Recovery runbook](./gke-cluster-lost.md) |
| Pods on `<new>` stay `ImagePullBackOff` with a 403 | The machine account `<new>-nodes` has lost its read access to the image registry. `apply-cluster.sh <new> --plan-only` shows it |

## This move only

Done on 2026-12-28; a later move skips this section. `cashight-v2-gke` was built before `terraform/cluster` existed. It was part of `terraform/gke`, so three stages differed. The full steps, with the exact lists, are in the [plan](../superpowers/plans/2026-12-28-gke-cluster-migration.md).

- **Before stage 1: prove the certificate** (plan, Task 1). Google normally uses one approval record per domain. The new approval uses one per project, so that a second certificate for the same name can exist. Temporary resources test this and are deleted again.
- **Before stage 2: the new release account** (plan, Task 9). Set `live_cluster = "cashight-v2-gke"` in the local `terraform.tfvars`, apply `terraform/gke` (6 to add, 2 to change, 0 to destroy), then point the repository variable `GKE_CI_SERVICE_ACCOUNT` at the new account and run one release.
- **Stage 6: `delete-cluster.sh` refuses this cluster** (plan, Task 12). Run `bash scripts/gke/delete-load-balancer.sh cashight-v2-gke`, lift its deletion protection with an apply of its own, and then remove its code from `terraform/gke`. That plan may destroy exactly the 19 resources in the plan's list.

## Record

`cashight-v2-gke` to `cashight-gke`:

| Step | Start | Duration | Result | Surprise |
|---|---|---|---|---|
| Certificate test (plan, Task 1) | 2026-12-28 13:25 | 40 min | Passed: two certificates shared one approval | One was `ACTIVE` after 5 minutes, the other after 40 |
| New release account (plan, Task 9) | 2026-12-28 14:27 | 8 min | 6 added, 2 changed; a release passed with it | None |
| Build | 2026-12-28 15:55 | 8 min | 19 added; certificate `ACTIVE` by the end; second plan clean; `prove-identity.sh` passed | Built before the planned date, with the owner's yes |
| First release to both clusters (PR 286) | 2026-12-28 16:18 | 14 min | Passed on both, the live one first | Both new pods landed on one node: a zone had no spare capacity |
| Pods required on two nodes (PR 287) | 2026-12-28 16:58 | 14 min | Passed; on each cluster two pods on two nodes in two zones | None |
| Switch | 2026-12-28 20:54 | 2 min | Smoke tests 16 of 16; sign-in and a statement upload worked | None |
| Soak | 2026-12-28 20:56 | Ended the same day | No failed uptime probe and no 5xx seen until then | The owner chose to delete the old cluster without the 7 days |
| Old cluster: load balancer deleted, protection lifted | 2026-12-28 21:49 | 10 min | Both done; the live API stayed healthy | Google took about 9 minutes to remove the load balancer |
| Old cluster removed from the code (PR 289) | 2026-12-28 22:17 | 6 min | Release passed on `cashight-gke` alone | None |
| Old cluster deleted | 2026-12-28 22:31 | 7 min | 19 destroyed, 2 alerts updated, as listed in the plan; no uptime probe failed | A trial plan wanted to create the web app bucket after a local DNS failure. Apply only a plan without errors that holds exactly the expected changes |
