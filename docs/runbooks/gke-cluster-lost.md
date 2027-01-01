# Runbook: the GKE cluster is broken or gone

Gets the API back when the cluster, or Argo CD on it, no longer works. To replace a cluster that still works, use the [migration runbook](./gke-cluster-migration.md) instead: it has no downtime.

**Tried on 2027-01-01:** a drill built a second cluster beside production and followed [Case C](#case-c-the-whole-cluster-is-gone) up to the switch, which it only checked ([Record](#record)). Steps marked **untried** were not part of it.

## What is safe

- **All data is on AWS.** The cluster stores nothing, so nothing in it needs a backup.
- **What runs is in Git:** the branch `deploy` holds the finished manifests, and Argo CD's settings are in `terraform/cluster`.
- **Argo CD is not needed to recover.** It goes down with its cluster, and a new cluster brings its own.
- **The web app's pages still load** without the API, but show no data.
- Uploads wait: a PDF that reached S3 is still parsed by the Lambdas.

## 1. Which case is it?

```bash
curl -sS -m 10 https://api.cashight.nghuy.link/health    # does the API answer?
kubectl get --raw /readyz                                # does the control plane answer?
kubectl -n argocd get pods                               # does Argo CD run?
gcloud container clusters list --project cashight        # does Google still have the cluster?
```

| API | Control plane | Argo CD | Case |
|---|---|---|---|
| Answers | Answers | Broken | [A. Only Argo CD](#case-a-only-argo-cd-is-broken) |
| Down | Answers | Any | [B. Only the API](#case-b-the-api-is-down-but-the-control-plane-answers) |
| Answers | Does not answer | Unknown | Wait, and look at [Google's status page](https://status.cloud.google.com). Nothing can be released meanwhile, but users are served |
| Down | Does not answer, or the cluster is not listed | Unknown | [C. The whole cluster](#case-c-the-whole-cluster-is-gone) |

If `kubectl` fails with a sign-in error, that is your computer and not the cluster: see [`gke-local-access.md`](./gke-local-access.md).

If the status page reports a problem in `asia-southeast1`, a new cluster there will probably not work either: see [What this does not cover](#what-this-does-not-cover).

## Case A: only Argo CD is broken

Users notice nothing. Releases fail and go back, because nothing applies them.

1. **Restart it.** This is often enough:

   ```bash
   kubectl -n argocd rollout restart deployment,statefulset
   kubectl -n argocd get pods
   ```

2. **Need a change before it works again?** Pause it first, or it undoes your change as soon as it is back. The commands are in [`gke.md` §5](../gke.md#5-rollback), "Manual undo".

3. **Reinstall it** if a restart does not help (**untried**). Terraform installs again only what is missing, so remove it first. The API keeps running: the application has no finalizer, and the chart leaves the application's definition in place.

   ```bash
   helm uninstall argocd -n argocd
   bash scripts/gke/apply-cluster.sh <name> --plan-only    # expect: helm_release.argocd is created, nothing destroyed
   bash scripts/gke/apply-cluster.sh <name>                # with the owner's yes
   ```

   Then [set the admin password again](#6-put-back-what-is-not-in-git). The login for the emails stays.

4. **Check:** the application is `Synced` and `Healthy`, and not paused.

   ```bash
   kubectl -n argocd get application cashight
   kubectl -n argocd get application cashight -o jsonpath='{.spec.syncPolicy.automated}{"\n"}'
   ```

## Case B: the API is down, but the control plane answers

Do not build a new cluster yet. Look first:

```bash
kubectl -n cashight get pods -o wide
kubectl -n cashight get events --sort-by=.lastTimestamp | tail -20
kubectl -n cashight logs deploy/cashight-api --tail 50
kubectl -n cashight describe gateway cashight | tail -20
```

- **It broke with a release:** go back on the branch `deploy` ([`gke.md` §5](../gke.md#5-rollback)).
- **Pods stay `Pending`:** Google has no machine for them, or a quota is used up. The events say which.
- **`ImagePullBackOff` with a 403:** the machines lost access to the image registry ([`gke.md` §9](../gke.md#9-security-notes-and-domains), "Node identity").
- **The pods are fine, but `/health` fails:** the certificate, DNS or an alert's email tells more ([`gke.md` §9](../gke.md#9-security-notes-and-domains)).

If it cannot be repaired, continue with Case C.

## Case C: the whole cluster is gone

`<lost>` is the broken cluster. `<new>` is a name that was never used: after `cashight-gke` comes `cashight-gke-2`. Do not reuse the old name: its address, certificate and roles may still exist.

**Expect 30 to 65 minutes without the API.** Measured: build 8 and 11 minutes, first release 14 and 18 (to two clusters). The certificate took 5 to 40 minutes in 2026 and was ready with the build in the drill. Time to write and merge the pull requests comes on top.

Building, switching and deleting each need the owner's yes. Every command runs from the repository root on `main`, with both clouds' credentials ([`gke.md`](../gke.md)).

### 1. Check the quota

```bash
gcloud compute regions describe asia-southeast1 --project cashight --format json |
  jq -r '.quotas[] | select(.metric == "SSD_TOTAL_GB") | "\(.metric) \(.usage)/\(.limit)"'
```

A cluster needs 200 to 300 GB, and the machines of `<lost>` may still count. The limit has been 1,000 GB since 2027-01-01. If too little is free, ask Google for more at once ([migration runbook](./gke-cluster-migration.md#1-prepare)) and continue meanwhile: the cluster itself can be built.

### 2. Name the new cluster

Pull request with **one new file and nothing else**, `terraform/cluster/clusters/<new>.tfvars`:

```hcl
cluster_name  = "<new>"
project_id    = "cashight"
argocd_public = true
```

The owner merges. This starts no release. Do not add the folder in `deploy/gke/clusters` yet: that starts a release, which would fail on a cluster that does not exist.

### 3. Build it

```bash
bash scripts/gke/apply-cluster.sh <new> --plan-only    # only additions: 0 to change, 0 to destroy
bash scripts/gke/apply-cluster.sh <new>                # with the owner's yes; applies without asking
```

Argo CD is part of the build, and follows the branch `deploy` from the start. Until step 4 it reports an error, because the branch has no folder for `<new>`. That is expected.

Wait until the certificate says `ACTIVE`. Do step 4 meanwhile.

```bash
gcloud certificate-manager certificates describe <new>-api \
  --location global --project cashight --format 'value(managed.state)'
```

### 4. Release to it

**One** pull request does both, because a release must pass on every cluster that has a folder:

- copy `deploy/gke/clusters/<lost>` to `deploy/gke/clusters/<new>` and change its four values: certificate map `<new>`; address, TLS policy and AWS role `<new>-api`;
- delete the folder `deploy/gke/clusters/<lost>`.

Before pushing:

```bash
bash scripts/gke/check-manifests.sh && bash scripts/gke/check-overlay.sh <new>
```

**Merge only when the certificate is `ACTIVE`:** the release checks the API over HTTPS. Merging starts the release. It commits the manifests to `deploy`, Argo CD on `<new>` applies them, and the checks reach `<new>` by its address.

If this first release fails, there is nothing to go back to on `<new>`. Read the failed step, fix it and merge again.

### 5. Move users

```bash
bash scripts/gke/switch-cluster.sh <new> --emergency   # with the owner's yes
```

`--emergency` does not contact `<lost>`. It still refuses unless the certificate is `ACTIVE`, `/health` answers on `<new>`, and only the DNS records of the API and Argo CD change. Users follow within about a minute. Then check:

```bash
curl -sS https://api.cashight.nghuy.link/health
bash scripts/gke/check-argocd-access.sh
```

The owner signs in to the app and uploads one statement.

### 6. Put back what is not in Git

Connect `kubectl` to `<new>` ([`gke-local-access.md`](./gke-local-access.md)).

1. **Argo CD's admin password.** A new installation makes its own:

   ```bash
   kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d; echo
   ```

   Sign in as `admin`, change it under **User Info → Update Password**, then delete the first one:

   ```bash
   kubectl -n argocd delete secret argocd-initial-admin-secret
   ```

2. **The login for Argo CD's emails:** [`gke.md` §16](../gke.md#16-monitoring), *Emails from Argo CD*, step 3. Until then it sends nothing.

3. **Alerts and dashboards.** By pull request, replace `<lost>` with `<new>` in `monitored_clusters` (`terraform/gke/variables.tf`) and in the dashboards (`terraform/monitoring`). After the merge, plan, show and, with a yes, apply both.

The Google sign-in client comes back by itself: its secret is in Secret Manager.

### 7. Delete the lost cluster

It costs money for as long as Google has any part of it. **Ask the owner for a yes first.**

**If its control plane answers again,** the usual command does everything:

```bash
bash scripts/gke/delete-cluster.sh "destroy <lost>"
```

Keep the computer awake until it ends (about 20 minutes; `caffeinate -ims` before the command helps on a Mac, but not with the lid closed).

**If it does not answer (untried),** that command tries three times, then stops and deletes nothing: only the cluster removes its load balancers, and Terraform cannot reach the objects inside. First make sure that it is not your own network. Then prepare it by hand.

1. **List its load balancers.** Google names their parts `gkegw1-<id>-…`, with one `<id>` per cluster:

   ```bash
   for which in api argocd; do
     ip=$(gcloud compute addresses describe "<lost>-$which" --global --project cashight --format 'value(address)')
     gcloud compute forwarding-rules list --global --project cashight --filter "IPAddress=$ip" --format 'value(name)'
   done
   ```

2. **Delete the parts,** in this order, because each uses the next. Set `id` from the names above. **Stop if `<new>` has the same `<id>`** (run step 1 with `<new>` to see it): these commands would then take production down.

   ```bash
   id=gkegw1-<id>
   parts() { gcloud compute "$@" --project cashight --filter "name~^$id-" --format 'value(name)'; }

   # Read this list before deleting anything in it.
   parts forwarding-rules list --global; parts target-https-proxies list; parts target-http-proxies list
   parts url-maps list; parts backend-services list --global; parts health-checks list; parts firewall-rules list

   parts forwarding-rules list --global | xargs -n1 gcloud compute forwarding-rules delete --global --quiet --project cashight
   parts target-https-proxies list      | xargs -n1 gcloud compute target-https-proxies delete --global --quiet --project cashight
   parts target-http-proxies list       | xargs -n1 gcloud compute target-http-proxies delete --global --quiet --project cashight
   parts url-maps list                  | xargs -n1 gcloud compute url-maps delete --global --quiet --project cashight
   parts backend-services list --global | xargs -n1 gcloud compute backend-services delete --global --quiet --project cashight
   parts health-checks list             | xargs -n1 gcloud compute health-checks delete --global --quiet --project cashight
   parts firewall-rules list            | xargs -n1 gcloud compute firewall-rules delete --quiet --project cashight
   ```

   Then the endpoint groups, one command per line of the list:

   ```bash
   gcloud compute network-endpoint-groups list --project cashight --filter 'network~/<lost>$' --format 'value(name,zone.basename())'
   gcloud compute network-endpoint-groups delete <name> --zone <zone> --project cashight
   ```

3. **Let Terraform forget what was inside.** Those objects are gone with the cluster:

   ```bash
   export TF_DATA_DIR="$PWD/terraform/cluster/.terraform-clusters/<lost>"
   terraform -chdir=terraform/cluster init -reconfigure -backend-config="key=cashight/cluster/<lost>/terraform.tfstate"
   terraform -chdir=terraform/cluster state list | grep -E '^(helm_release|kubernetes_)'
   ```

   **Check that the command names `<lost>`, not `<new>`,** then pass the listed addresses to `terraform -chdir=terraform/cluster state rm`. If `gcloud container clusters list` no longer shows `<lost>`, also remove `google_container_cluster.this`. Then `unset TF_DATA_DIR`.

4. Run `delete-cluster.sh` as above. It deletes the rest: the cluster, network, addresses, certificates and roles.

**Afterwards:** delete `terraform/cluster/clusters/<lost>.tfvars` by pull request. The folder `clusters/<lost>` on the branch `deploy` stays; nothing reads it.

### 8. Correct this runbook

Write down in [Record](#record) how long each step took and what was different.

## What this does not cover

**The loss of the whole region `asia-southeast1`.** The image registry is in that region too, and the region is written into the scripts and Terraform. Accepted for a personal app on 2026-12-30. The data on AWS, in `ap-southeast-1`, is not affected, so waiting for Google loses nothing.

## Record

| Date | What | Duration | Result | Surprise |
|---|---|---|---|---|
| 2027-01-01 13:40 | Drill: build `cashight-gke-2` beside production | 11 min | 33 added; both certificates `ACTIVE` by the end; `prove-identity.sh` passed | Two clusters used 491 GB of SSD: the old limit of 500 GB was too low |
| 2027-01-01 13:57 | First release, to both clusters | 18 min | Argo CD set up the API on the empty cluster without a manual step, 2 min after the commit; `switch-cluster.sh --check` passed | None |
| 2027-01-01 14:31 | A release whose pods never start, broken on the new cluster only | 16 min | The old pods kept serving; the alert emails arrived; both clusters and the Lambdas went back by themselves; 69 of 69 health checks of production passed | Argo CD gave up 6 min after the commit, before the 10 min limit |
| 2027-01-01 15:08 | Delete the cluster, first try | 41 min | Stopped; nothing was deleted | The computer fell asleep, and the script took the cluster for a broken one. Now it tries again, then stops at once |
| 2027-01-02 05:21 | Delete the cluster, second try | 14 min | 33 destroyed; nothing left in Google Cloud or AWS | None |
