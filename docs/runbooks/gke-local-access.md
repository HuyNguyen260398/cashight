# Runbook: connect to the GKE cluster from your workstation

Gives `kubectl` on your machine access to the production cluster.

| | |
|---|---|
| Cluster | `cashight-gke` (GKE Autopilot). To see the live one: `terraform -chdir=terraform/gke output live_cluster` |
| Project | `cashight` |
| Location | `asia-southeast1` |
| Namespace | `cashight` |
| Context name | `gke_cashight_asia-southeast1_cashight-gke` |

**This is production, and there is no staging cluster.** With an owner account
every `kubectl` command that writes takes effect at once. See
[Stay safe](#stay-safe) before running anything that is not a read.

The control plane has no IP endpoint. It is reached over a DNS name, and Google
IAM decides who gets in, so no VPN, bastion or IP allowlist is involved.

## Quick start

If the tools are installed and you are signed in:

```bash
gcloud container clusters get-credentials cashight-gke \
  --location asia-southeast1 --project cashight --dns-endpoint
kubectl -n cashight get pods
```

Two `cashight-api` pods, `1/1 Running`, means you are connected.

## 1. Install the tools (once)

You need `gcloud`, `gke-gcloud-auth-plugin` and `kubectl`. On macOS:

```bash
brew install --cask gcloud-cli
gcloud components install gke-gcloud-auth-plugin
brew install kubectl
```

Check all three are on `PATH`:

```bash
for t in gcloud gke-gcloud-auth-plugin kubectl; do command -v $t || echo "MISSING: $t"; done
```

## 2. Sign in to Google Cloud

```bash
gcloud auth login
gcloud auth list          # the active account is marked with *
```

`kubectl` uses this sign-in. `gcloud auth application-default login` is a
separate one that Terraform uses; `kubectl` does not need it.

The account needs an IAM role on project `cashight`. The project owner already
has full access. For anyone else, grant the smallest role that fits:

| Role | Allows |
|---|---|
| `roles/container.viewer` | Connect and read. No `exec`, no Secrets, no changes |
| `roles/container.developer` | Also change workloads, `exec` into pods and read Secrets |

`roles/container.clusterViewer` can connect but cannot read pods.

## 3. Get credentials

```bash
gcloud container clusters get-credentials cashight-gke \
  --location asia-southeast1 --project cashight --dns-endpoint
```

This adds the context to `~/.kube/config` and **makes it the current one**. The
file holds no password or token: the auth plugin fetches a short-lived token
from your `gcloud` sign-in on each use.

`scripts/gke/apply.sh` ends with the same command for the live cluster, so an
infrastructure apply also switches your current context to production.

While two clusters run, keep each one's credentials in a file of its own:
`bash scripts/gke/cluster-credentials.sh <name> <file>`, then
`KUBECONFIG=<file> kubectl ...`.

**Optional: keep it out of your default kubeconfig.** Useful when you also work
with other clusters. It applies to the current terminal only:

```bash
export KUBECONFIG="$HOME/.kube/cashight-gke"   # set this before get-credentials
```

## 4. Check the connection

```bash
kubectl config current-context      # gke_cashight_asia-southeast1_cashight-gke
kubectl -n cashight get deploy,pods,svc,gateway,httproute
kubectl auth can-i list pods -n cashight
```

Healthy looks like this: Deployment `cashight-api` is `2/2`, and Gateway
`cashight` shows `PROGRAMMED True`.

## Everyday read-only commands

```bash
kubectl -n cashight logs deploy/cashight-api --tail=50            # one pod
kubectl -n cashight logs -l app.kubernetes.io/name=cashight-api --prefix --tail=50   # both pods
kubectl -n cashight get events --sort-by=.lastTimestamp
kubectl -n cashight describe pod <pod>
kubectl -n cashight top pods
kubectl -n cashight rollout history deployment/cashight-api
```

Reach the API directly, bypassing the load balancer:

```bash
kubectl -n cashight port-forward svc/cashight-api 18080:8080
curl -i localhost:18080/readyz      # in a second terminal; expect 200
```

This is the production API with production data. For development use
`pnpm dev:local` ([`local-development.md`](../local-development.md)).

The image has no shell, so `exec ... -- sh` fails. Run Node by its full path:

```bash
kubectl -n cashight exec deploy/cashight-api -- /nodejs/bin/node -e 'console.log(process.version)'
```

## Open Argo CD

**By name:** <https://argocd.cashight.nghuy.link>
([`gke.md` §9](../gke.md#9-security-notes-and-domains)). Sign in with Google,
then with Argo CD's own `admin` login.

**Through the tunnel:** works without the name, its DNS record or Google's
sign-in page, and is the only way for the `argocd` command line:

```bash
kubectl -n argocd port-forward svc/argocd-server 8443:443
```

Then open <https://localhost:8443>. The browser warns about the certificate,
because Argo CD made it itself; that is expected here, and only here.

| At the name you see | Meaning |
|---|---|
| "You don't have access" | Wrong Google account, or `argocd_user_email` is empty. A new role can take some minutes |
| `redirect_uri_mismatch` | The sign-in client lacks the return address `https://iap.googleapis.com/v1/oauth/clientIds/<client ID>:handleRedirect` |
| A 502 | Argo CD's pod is not healthy: `kubectl -n argocd get pods` |
| Argo CD's login, with no Google sign-in before it | You may be signed in to Google already. Run `bash scripts/gke/check-argocd-access.sh`; if it fails, close the entry point (`gke.md` §9) |

## Stay safe

- **Check the context first:** `kubectl config current-context`. In scripts,
  pass `--context gke_cashight_asia-southeast1_cashight-gke` instead of
  relying on the current one.
- **Do not change the cluster by hand.** Argo CD undoes manual
  changes to the API within seconds, and Terraform (`terraform/cluster`) owns
  the namespaces and access rules. Change the files and open a PR.
- **To undo a release,** revert it on the branch `deploy`
  ([`gke.md` §5](../gke.md#5-rollback)). Only if Argo CD is broken, pause it
  and use `kubectl` ([recovery runbook](./gke-cluster-lost.md)).
- Do not paste logs, ConfigMaps or `describe` output into public issues or PRs
  without reading them first.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `gke-gcloud-auth-plugin not found` | The plugin is missing or not on `PATH`. Repeat step 1, then open a new terminal |
| `The connection to the server localhost:8080 was refused` | No context is set, or `KUBECONFIG` points at an empty file. Check `echo $KUBECONFIG`, then repeat step 3 |
| `context was not found for specified context` | Credentials were never fetched into this kubeconfig. Repeat step 3 |
| `Could not find [cashight-gke] in [...]` | Wrong `--location`. It is `asia-southeast1` |
| Asked to sign in again, or `Reauthentication` errors | The Google session expired. Run `gcloud auth login` |
| `Forbidden`, or a missing `container.*` permission | Wrong account (`gcloud auth list`) or a missing role (step 2) |
| Timeout, or an old IP address in the server field | Stale credentials from before a rebuild. Repeat step 3 |
| `version difference between client and server exceeds the supported minor version skew` | Only a warning; reads still work. Before making changes, use a `kubectl` within one minor version of the server (`kubectl version`) |

If `kubectl` fails but `https://api.cashight.nghuy.link/health` returns 200, the
app is fine and the problem is on your side.

## Disconnect

Remove the cluster from your kubeconfig. This does not affect the cluster:

```bash
kubectl config delete-context gke_cashight_asia-southeast1_cashight-gke
kubectl config delete-cluster gke_cashight_asia-southeast1_cashight-gke
kubectl config delete-user gke_cashight_asia-southeast1_cashight-gke
```

On a machine you no longer use, also run `gcloud auth revoke`.
