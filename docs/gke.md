# Production on GKE

**This is Cashight's production stack.** The API runs on a GKE Autopilot cluster in Google Cloud, and everything else runs on AWS. The web app is `https://cashight.nghuy.link` (AWS CloudFront); the API is `https://api.cashight.nghuy.link` (cluster `cashight-gke`, project `cashight`, Singapore `asia-southeast1`). It has its own workers, sign-in client, release, uploads, queues and exports. It went live on 2026-12-06. Since 2026-12-10 it **shares v1's statements and AWS invoices**: the API and workers read and write v1's table `cashight` and bucket `cashight-statements`, so both apps show the same data and an upload on either appears on both (§13).

**Since 2026-12-17 it serves the main names** (`cashight.nghuy.link`, `api.cashight.nghuy.link`); until then it was `cashight-gcp.nghuy.link`, which no longer exists. v1 (the serverless app in `terraform/legacy/`) moved to `https://cashight-old.nghuy.link` and `https://api.cashight-old.nghuy.link`, and was retired on 2026-12-19 ([`v1-bring-back.md`](./v1-bring-back.md)).

**The name `v2`.** Nothing live uses it any more. Until 2026-12-28 the `environment` labels and tags were `v2-gke`, `v2-gke-data` and `v2-workers`; they are now `gke`, `gke-data` and `gke-workers`, so a cost report by tag has to include both across that date. The first cluster, `cashight-v2-gke`, was replaced by `cashight-gke` on 2026-12-28: [`runbooks/gke-cluster-migration.md`](./runbooks/gke-cluster-migration.md).

**Earlier stacks.** The EKS stacks (v2 and v2 minimal) were test environments, deleted on 2026-12-26. Their code and guides are in Git under the tag `archive/eks`: `git show archive/eks:docs/platform.md`.

Design: [`docs/superpowers/specs/2026-12-01-cashight-v2-gke-design.md`](./superpowers/specs/2026-12-01-cashight-v2-gke-design.md). Plan: [`docs/superpowers/plans/2026-12-01-cashight-v2-gke.md`](./superpowers/plans/2026-12-01-cashight-v2-gke.md).

Every command runs from the repository root, with both clouds' credentials:

```bash
export AWS_REGION=ap-southeast-1
eval "$(aws configure export-credentials --format env)"
gcloud auth application-default login
gcloud auth application-default set-quota-project cashight
```

**In a checkout from before the 2026-12-28 rename,** `terraform init` stops with "Backend configuration changed". Run `terraform -chdir=terraform/<root> init -reconfigure` once for each root. Never use `-migrate-state`: it could write an old copy of the state over the current one.

## 1. Overview and architecture

```
Browser ── cashight.nghuy.link ── CloudFront (S3 origin, terraform/gke)
   │
   └── api.cashight.nghuy.link (A, TTL 60) ── global static IP 34.120.79.4
                │  Certificate Manager certificate (DNS-authorized in Route 53)
                ▼
       Global external Application Load Balancer (GKE Gateway gke-l7-global-external-managed)
                │  NEG, health check GET /readyz
                ▼
       GKE Autopilot cashight-gke (asia-southeast1, DNS-based control-plane endpoint only)
         └─ cashight-api ×2 (merged API, all routes; PodDisruptionBudget minAvailable 1)
                │  projected token (aud sts.amazonaws.com) → AssumeRoleWithWebIdentity
                ▼  IAM role cashight-gke-api, directly from the nodes' public IPs
       AWS ap-southeast-1: DynamoDB cashight-gcp, S3 cashight-gcp-{statements,uploads,cost-exports}-<account>

uploads bucket ─(S3→SQS)─► cashight-gcp-parse ─► Lambda cashight-gcp-parser-worker
                           cashight-gcp-invoice-parse ─► Lambda cashight-gcp-invoice-parser-worker
```

| Piece | Where | Notes |
|---|---|---|
| Data plane, state `cashight/data/terraform.tfstate` | `terraform/data` | DynamoDB `cashight-gcp` (deletion protection, point-in-time recovery), the three `cashight-gcp-*` buckets (statements versioned; CORS for `https://cashight.nghuy.link` only), the two parse queues with DLQs and the uploads notification. Persistent: no script destroys it. Since 2026-12-10 only its uploads and cost-exports buckets and the queues are in use; its table and statements bucket are idle (they hold a 2026-12-09 snapshot of v1's data) and are the rollback target for the shared-data change (§13). |
| Lasting parts, state `cashight/gke/terraform.tfstate` | `terraform/gke` | Everything that outlives a cluster. `live_cluster` in its local `terraform.tfvars` names the cluster the API's DNS record points at. Google: project services, Artifact Registry `cashight`, the approval behind every cluster's API certificate, GitHub Workload Identity Federation and the CI service account, the uptime check, the alerts and the optional budget. AWS: the CI role `cashight-gke-github-ci`, the web app bucket, distribution and `us-east-1` certificate, the dedicated Cognito client `cashight-gcp-spa`, and the Route 53 records. Reads `terraform/data` and v1's state. |
| A cluster, state `cashight/cluster/<name>/terraform.tfstate` | `terraform/cluster` | One cluster per state, applied only by `scripts/gke/apply-cluster.sh <name>`: network, Autopilot cluster, machine account, static IP, TLS policy, certificate, API role, namespace and release RBAC. All names come from `cluster_name`, set in `clusters/<name>.tfvars`. |
| Workers, state `cashight/workers/terraform.tfstate` | `terraform/workers` | `cashight-gcp-parser-worker` and `cashight-gcp-invoice-parser-worker` on the `cashight-gcp` queues, through a `live` alias the release moves. Reads `terraform/data`. |
| Manifests | `deploy/gke/base`, `deploy/gke/clusters/<name>` | A release deploys to every folder in `clusters`; each sets the four values of its cluster. The base: ServiceAccount, ConfigMap, Deployment (2 replicas, always on two nodes, in two zones when there is room, 45 s drain), PodDisruptionBudget, Service (NEG), Gateway, two HTTPRoutes (HTTPS, and HTTP 301 to HTTPS), HealthCheckPolicy (`/readyz`). Checked by `scripts/gke/check-manifests.sh` and `scripts/gke/check-overlay.sh <name>`. |
| Argo CD | `terraform/cluster/argocd*.tf`, `argocd-values.yaml` | One per cluster, in the namespace `argocd`, installed with the cluster. Applies `clusters/<name>/manifests.yaml` from the branch `deploy`, removes what left it, and undoes manual changes in `cashight`. Open it: [`gke-local-access.md`](./runbooks/gke-local-access.md#open-argo-cd). |
| Release | `.github/workflows/gke-release.yaml` | Image → workers → commit to the branch `deploy` → Argo CD applies it → gates → web app (§4). |

`cashight-api` runs `/app/api-all/index.js`, the parse workers are SQS-triggered Lambdas, and **AI summaries are off** (`AI_SUMMARY_ENABLED=false`, both summary routes answer 404; `NEXT_PUBLIC_ENABLE_AI_SUMMARY=false` in the web app build). The image is linux/amd64.

## 2. One-time setup

1. **Google project.** `bash scripts/gke/bootstrap-project.sh cashight <billing-account>` creates the project if needed, links billing if it is not enabled, and enables the two APIs Terraform needs first. Idempotent. Then set up Application Default Credentials with quota project `cashight` (above).
2. **Data plane.** Check the names are free (`aws dynamodb describe-table --table-name cashight-gcp` → `ResourceNotFoundException`, and the same for the queues and buckets), then `terraform -chdir=terraform/data init` and `apply`.
3. **Authorization seed.** Not needed since 2026-12-10: the API reads the authorization records from v1's shared table, where v1's auth-guard writes them. (Before, a script, now only under the tag `archive/eks`, copied them.)
4. **Local variables.** Create `terraform/gke/terraform.tfvars` (gitignored) from `terraform.tfvars.example`: `project_id`, `live_cluster` (required: a missing value stops the apply instead of moving users), `dns_live = false` until go-live, `alert_email` for the API-down alert (§9), and for the budget `enable_budget` and `billing_account` (§11).
5. **Repository variables** for the release, from `terraform -chdir=terraform/gke output`: `GKE_WIF_PROVIDER` (`wif_provider_name`), `GKE_CI_SERVICE_ACCOUNT`, `GKE_ARTIFACT_REPOSITORY`, `GKE_AWS_CI_ROLE_ARN`, `GKE_FRONTEND_BUCKET`, `GKE_CLOUDFRONT_DISTRIBUTION_ID`, `GKE_CLOUDFRONT_DOMAIN` and `GKE_COGNITO_SPA_CLIENT_ID`. The shared ones (`COGNITO_AUTHORITY`, `COGNITO_USER_POOL_ID`, `COGNITO_SMOKE_CLIENT_ID`, `COGNITO_HOSTED_UI_DOMAIN`, the two `NEXT_PUBLIC_ENABLE_AWS_*` flags) already exist. The release also reads the `cashight-smoke` client's secret from the SSM parameter `/cashight/prod/smoke-client-secret`, set out of band: Cognito does not return a secret that was rotated in place, so save it there when rotating, and keep it out of Terraform.

## 3. Apply

```bash
bash scripts/gke/apply.sh                        # terraform/gke: plan to a file, apply it, fetch the live cluster's credentials
bash scripts/gke/apply-cluster.sh <name>         # terraform/cluster: one cluster; --plan-only shows the plan first
bash scripts/gke/prove-identity.sh <name>        # the gate before the first deploy to a cluster
terraform -chdir=terraform/workers init && terraform -chdir=terraform/workers apply
```

**When both folders change, apply `terraform/gke` first:** `terraform/cluster` reads its outputs, for example the certificate approvals and the sign-in client of Argo CD's name (§9).

`apply.sh` never touches the data root, the workers or `terraform/cluster`. `apply-cluster.sh` applies without asking, and refuses a plan that destroys or replaces anything. `apply.sh` fetches credentials over the DNS-based control-plane endpoint (`gcloud container clusters get-credentials cashight-gke --location asia-southeast1 --project cashight --dns-endpoint`); the IP endpoint is disabled. To connect without applying anything, see [`runbooks/gke-local-access.md`](./runbooks/gke-local-access.md). `prove-identity.sh` runs a Pod as `cashight/cashight-api` with the projected token and expects it to assume `<name>-api`, then the same Pod as `default` and expects `AccessDenied`; it exits 0 only when both hold. Re-running any of these is safe. After go-live `terraform.tfvars` holds `dns_live = true`, and `apply.sh` keeps the records.

## 4. Deploy and how the gate works

Every push to `main` (every merged PR) that touches the app, the overlay, the release scripts or the workflow (and `workflow_dispatch`) runs `gke-release.yaml`, one run at a time. It is the only workflow a push to `main` runs: v1 deploys only when someone dispatches Application Deploy (`scripts/gke/check-release-triggers.sh`, in GKE CI). Google access is keyless: GitHub's OIDC token is exchanged through the WIF provider for the CI service account; AWS access assumes `cashight-gke-github-ci`.

1. **image**: build `cashight-backend:<sha>-amd64`, push it to Artifact Registry and resolve the digest.
2. **deploy**:
   1. `pnpm build:lambdas`; record the rollback state: the head of the branch `deploy` (`scripts/gke/release-clusters.sh record`) and the `live` versions of both workers and the auth guard.
   2. `scripts/gke/deploy-workers.sh`: for each worker and `cashight-auth-guard` (the Cognito pool's sign-up and token trigger, in `terraform/shared`; both apps sign in through it), upload, publish a version, move `live`. The auth guard switches all at once, with no canary.
   3. Pin the digest and version the release (per-release ConfigMap `cashight-env-<sha12>`). Render every cluster in `deploy/gke/clusters` and check it. Then, for each one, the live cluster first (`scripts/gke/release-clusters.sh deploy`), do steps 4 to 6. The first failure stops the release.
   4. Commit the cluster's finished manifests to the branch `deploy`, as `clusters/<name>/manifests.yaml` with no application code. `scripts/gke/deploy-branch.sh` is its only writer; never edit it by hand. Argo CD on that cluster sees the commit within about a minute and applies it ([design](./superpowers/specs/2026-12-30-gitops-argocd-design.md)); `wait-argocd.sh` waits until exactly that commit is synced and healthy. The rollout is `maxSurge 1, maxUnavailable 0`; each old pod keeps serving for 45 s after its `/readyz` turns 503, because the global load balancer keeps sending it requests for up to about 20 s. Argo CD removes the previous release's ConfigMap last.
   5. `scripts/gke/api-endpoint.sh` prints the cluster's static IP when the API hostname does not resolve to it, so the checks connect there with the hostname kept for TLS; for the live cluster it prints nothing and the checks go through DNS. `wait-revision.sh` waits until `/health` reports the new pod-template hash.
   6. API smoke suite with a freshly minted token (`SMOKE_SCOPE=api`), including `SMOKE_EXPECT_AI_SUMMARY_DISABLED=true`. After the first cluster it accepts a cached Cost Explorer answer (`SMOKE_ACCEPT_CACHED_COSTS=true`), because the clusters share that cache.
   7. On any failure: every cluster and the Lambdas are rolled back (§5), and the job fails.
3. **spa**: only after **deploy** passes, build the web app for `cashight.nghuy.link` with the dedicated client, upload it, invalidate CloudFront, then the web app smoke suite (`SMOKE_SCOPE=app`).

Do not run the full smoke suite by hand within 5 minutes before or during a release: the Cost Explorer check's refresh has a 5-minute cooldown per query, and the release's check then gets `CACHE` and fails.

## 5. Rollback

A failed release goes back by itself; the drill of 2026-12-31 proved it in production. The steps by hand below have not been needed yet. They run from the workstation with the credentials of `scripts/gke/apply.sh`. If the cluster or Argo CD itself is broken, follow [the recovery runbook](./runbooks/gke-cluster-lost.md).

**Take the stack off DNS.** Set `dns_live = false` in `terraform/gke/terraform.tfvars`, then run `bash scripts/gke/apply.sh`. The plan removes `aws_route53_record.api[0]` (`api.cashight.nghuy.link`), `aws_route53_record.app["A"]` and `["AAAA"]` (`cashight.nghuy.link`) and the uptime check `cashight-gcp-api-health`, and nothing else: read it before it applies. The API keeps serving through the static IP, and the web app through the CloudFront domain, so `go-live.sh` can put it back. Resolvers that cached the records keep them for up to the TTL (60 s for the API; the aliases follow CloudFront's). `dns_live` must stay in `terraform.tfvars`: `go-live.sh` writes it there because a plan without it would remove the records.

**A bad release.** The release workflow rolls a failed release back itself: one commit on `deploy` undoes the release, the workflow waits until Argo CD has applied it and `/health` reports the earlier version, and `scripts/gke/rollback.sh` moves the `live` aliases of both workers and the auth guard back. If new pods never become ready, Argo CD starts the way back only after the rollout has counted as failed (5 minutes, `progressDeadlineSeconds`); the old pods serve all the while (tried on a second cluster on 2027-01-01). To test all this, start the workflow by hand with **drill**: it releases, passes every check, then fails on purpose. The run ends red, and `go-live.sh` and `switch-cluster.sh` want a green one, so release again afterwards. For a bad release that passed its checks, revert the commit on `main` through a PR; merging it starts a release. Dispatching the workflow from any other ref fails, because the CI identities trust only `main`. Do not hand-run the full smoke suite within 5 minutes of a release: a Cost Explorer refresh has a 5-minute cooldown per query, and the release's smoke check then fails.

**Back to another cluster.** While two clusters run, `bash scripts/gke/switch-cluster.sh <name>` moves users to either one ([runbook](./runbooks/gke-cluster-migration.md#4-switch)).

**Manual undo of the API or a worker.** Undo the API on the branch `deploy`: Argo CD applies it within about a minute, on every cluster. Do not use `kubectl rollout undo`: Argo CD removes the ConfigMap of an earlier release, and its pods cannot start without it.

```bash
git fetch origin deploy && git log --oneline origin/deploy       # find the good release
bash scripts/gke/deploy-branch.sh revert <full SHA of that commit>
kubectl get application cashight -n argocd                       # Synced, Healthy
```

If Argo CD does not work, pause it and apply that release yourself, on every cluster in `deploy/gke/clusters`. Without the pause it undoes what you do as soon as it is back. Revert the branch too before you end the pause.

```bash
kubectl patch application cashight -n argocd --type merge -p '{"spec":{"syncPolicy":{"automated":{"enabled":false}}}}'
git show <SHA>:clusters/<cluster>/manifests.yaml | kubectl apply -f -
# Later, end the pause:
kubectl patch application cashight -n argocd --type merge -p '{"spec":{"syncPolicy":{"automated":{"enabled":true}}}}'
```

The workers:

```bash
aws lambda list-versions-by-function --function-name cashight-gcp-parser-worker --query 'Versions[].Version'
aws lambda update-alias --function-name cashight-gcp-parser-worker --name live --function-version <V>
aws lambda update-alias --function-name cashight-gcp-invoice-parser-worker --name live --function-version <V>
aws lambda update-alias --function-name cashight-auth-guard --name live --function-version <V>
```

## 6. Go-live

```bash
bash scripts/gke/go-live.sh --check   # every precondition and the plan; changes nothing
bash scripts/gke/go-live.sh
```

It refuses unless the API certificate is `ACTIVE`, `/health` answers `ok` through the static IP, the latest release on `main` is green, `index.html` is in the web app bucket, `cashight-gcp-spa` has exactly the two `cashight.nghuy.link` URLs, no record for either hostname exists outside this stack, the plan (`dns_live=true`, saved) only creates the API record, the two web app aliases, the uptime check and the alerts, and both `cashight-gcp` buckets allow exactly `https://cashight.nghuy.link`. Then it writes `dns_live = true` to `terraform.tfvars`, applies the saved plan, waits for both hostnames at the zone's nameserver and at the local resolver (a resolver may hold a cached negative answer for up to 15 minutes), runs the smoke suite through DNS (unauthenticated) and checks the web app and the uptime check. It never touches the data root or the workers, and never calls `gh variable`. Re-running it when already live changes nothing. To take the stack off DNS, see §5.

## 7. Delete a cluster, or everything

**One cluster:** `bash scripts/gke/delete-cluster.sh "destroy <name>"`. It refuses the live cluster and one that releases still deploy to, deletes the load balancers of the API and of Argo CD, waits until both static IPs are free, lifts the deletion protection and destroys that cluster's state only. Follow the [migration runbook](./runbooks/gke-cluster-migration.md#6-delete-the-old-cluster). A cluster that no longer answers needs [steps by hand first](./runbooks/gke-cluster-lost.md#7-delete-the-lost-cluster).

**The whole stack.** No script does this, so that nothing can do it by accident. By hand, reading every plan before applying it:

1. Turn off the GKE Release workflow (`gh workflow disable gke-release.yaml`).
2. Take the stack off DNS (§5). In the same apply, set `live_cluster` to a name no cluster has, such as `cashight-gke-none`.
3. Remove the cluster's folder from `deploy/gke/clusters` in your checkout, then run `delete-cluster.sh`.
4. Empty the web app bucket. Terraform refuses to delete it while it holds files.
5. `terraform -chdir=terraform/gke destroy`.

`terraform/data`, `terraform/workers`, `terraform/shared` and the Google project stay. Google keeps a deleted identity pool for 30 days. To build again within that time, restore it first, then import `google_iam_workload_identity_pool.github` and `google_iam_workload_identity_pool_provider.cashight`:

```bash
gcloud iam workload-identity-pools undelete github --location=global --project=cashight
gcloud iam workload-identity-pools providers undelete cashight --workload-identity-pool=github --location=global --project=cashight
```

## 8. Logs

- **API:** Cloud Logging, structured JSON (`request`, `listening`, `shutting down`): `gcloud logging read 'resource.type="k8s_container" AND resource.labels.namespace_name="cashight"' --project cashight --limit 50`. Free inside the 50 GiB/project/month allotment.
- **Load balancer:** `resource.type="http_load_balancer"`; `jsonPayload.statusDetails` says why a request failed (for example `failed_to_connect_to_backend`).
- **Workers:** `/aws/lambda/cashight-gcp-parser-worker` and `/aws/lambda/cashight-gcp-invoice-parser-worker` in CloudWatch Logs.
- **Live:** `kubectl logs -n cashight deploy/cashight-api`, `kubectl get events -n cashight --sort-by=.lastTimestamp`.
- The image is distroless: there is no shell, `cat` or `node` on `PATH`. To read process state, `kubectl exec ... -- /nodejs/bin/node -e '...'`.

## 9. Security notes and domains

- **Cross-cloud trust.** The API role `cashight-gke-api` trusts one issuer (the cluster's OIDC issuer, registered as an IAM OIDC provider), one subject (`system:serviceaccount:cashight:cashight-api`) and one audience (`sts.amazonaws.com`). Its permissions come from `terraform/modules/cashight_api_access` on v1's shared table and statements bucket and this stack's own uploads and cost-exports buckets. The pod mounts only the projected token (`automountServiceAccountToken: false`).
- **CI identity.** The WIF provider accepts only `assertion.repository == 'HuyNguyen260398/cashight' && assertion.ref == 'refs/heads/main'`. The CI service account can push to the `cashight` repository and view the cluster. Inside it, Kubernetes RBAC lets it read the `cashight` namespace (no Secrets) and Argo CD's application, and change nothing: Argo CD applies the release, and may change only the API's kinds in `cashight`. The AWS CI role trusts the same repository and branch, and reaches only this stack's bucket, distribution, workers and the smoke client's secret.
- **Node identity.** Each cluster's nodes run as an account of their own, `<name>-nodes`, limited to `roles/container.defaultNodeServiceAccount` and read access to the `cashight` image repository (`terraform/cluster`). Nothing runs as the project's default Compute Engine service account; Google creates it with Editor, and `terraform/gke/node_identity.tf` removes that. If pods stay in `ImagePullBackOff` with a 403, check the repository grant first.
- **Control plane.** Only the DNS-based endpoint is enabled; access is IAM-authenticated. The IP endpoint is off.
- **Public node IPs.** Autopilot nodes have external IPs so they reach AWS without Cloud NAT. Autopilot's default firewall admits only the load balancer's health checks and proxies to Pod ports; nodes expose no SSH. Private nodes plus Cloud NAT (≈ $5–8/month more) is the fallback if this is ever rejected.
- **Shared project.** `cashight` is not dedicated to this stack. Terraform enables services with `disable_on_destroy = false`, manages no project-level IAM beyond the CI service account's own bindings, and no script deletes the project.
- **Shared data (since 2026-12-10).** Statements, AWS invoices, upload jobs, authorization records and Cost Explorer caches live in v1's table `cashight` and bucket `cashight-statements`, which the API role and the two worker roles can read and write (§13). Teardown removes only those grants, never v1's data. Also shared with v1 or the account: v1's Cognito user pool (this stack adds its own client `cashight-gcp-spa` and uses the smoke client; no v1 client is edited), v1's SSM parameter `/cashight/prod/pdf-password` (read-only, parser worker), the Route 53 zone `nghuy.link.` (distinct records), the account's GitHub OIDC provider, and the AWS account.
- **Domains and origins (since 2026-12-17).** `cashight.nghuy.link`: CloudFront alias (A and AAAA) to the web app distribution, with the `us-east-1` ACM certificate `aws_acm_certificate.frontend_main`. `api.cashight.nghuy.link`: A record (TTL 60) to the live cluster's static IP, Google-managed certificate `cashight-gke-api`. The ACM validation CNAME for `cashight.nghuy.link` is the same record v1's old certificate used; `terraform/gke` manages it and v1 only forgot it. The hostnames are `local.app_hostname` / `local.api_hostname` in `terraform/gke/main.tf`. The origin `https://cashight.nghuy.link` is configured in four places, plus the release build (`NEXT_PUBLIC_APP_ORIGIN`, `NEXT_PUBLIC_API_BASE_URL`); `scripts/gke/check-manifests.sh` fails unless the overlay, the route and the build agree: the API's `ALLOWED_ORIGIN` (overlay ConfigMap), the CORS rules of the uploads and cost-exports buckets (data root), and the callback and sign-out URLs of `cashight-gcp-spa`. The API accepts tokens only from `cashight-gcp-spa` and the smoke client (`COGNITO_CLIENT_IDS`); a v1 token is answered 401.
- **API-down alert (added 2026-12-07).** `cashight-gcp-api-health` runs every 60 s from six regions. The alert policy `cashight-gcp-api-down` emails `alert_email` (set in the gitignored `terraform.tfvars`) when more than one region fails for a minute, so one region's blip does not page, and closes itself 30 minutes after recovery. Its email names the runbook sections to start from. It exists only with `dns_live` and a non-empty `alert_email`, and costs nothing: alerting is not billed before September 2027, and policies on uptime metrics are exempt from the announced charges (Google Cloud Observability pricing, checked 2026-12-07).
- **Argo CD's name (live since 2026-12-30).** `argocd.cashight.nghuy.link` has a Gateway, address and certificate of its own, so nothing about it can touch the API's. Google's Identity-Aware Proxy (IAP) stands in front: a visitor signs in with Google, and only the one account in `argocd_user_email` gets through to Argo CD's own login. Design: [`2026-12-30-argocd-domain-design.md`](./superpowers/specs/2026-12-30-argocd-domain-design.md).

  | Setting | Where | Effect |
  |---|---|---|
  | `argocd_user_email` | `terraform/gke/terraform.tfvars`, never committed | Who gets in; empty means nobody |
  | `argocd_iap_client_id` | `terraform/gke/argocd_access.tf` | The sign-in client. Not secret |
  | `argocd_public` | `terraform/cluster/clusters/<name>.tfvars` | Opens the entry point on that cluster |
  | `argocd_dns_live` | `terraform/gke/terraform.tfvars` | Makes the DNS record, which follows `live_cluster` |

  - **Is it closed to strangers?** `bash scripts/gke/check-argocd-access.sh` tries to get in without a sign-in and fails if anything but Google answers. The workflow `argocd-access.yaml` runs it after every release; a failure there does not make the release red. "No answer" on every line means closed or down; any other line means close it now.
  - **Close it.** First take the name out of DNS: `argocd_dns_live = false` in `terraform.tfvars`, then `bash scripts/gke/apply.sh`. Then set `argocd_public = false` and run `bash scripts/gke/apply-cluster.sh <name> --allow-destroy 'helm_release.argocd_access[0]'`. The sign-in policy and its Secret stay on purpose, so the sign-in works until the load balancer is gone. In an emergency, `kubectl -n argocd delete gateway argocd` starts closing it without waiting for Terraform (Google needs some minutes); then do the steps above. Reach Argo CD [through the tunnel](./runbooks/gke-local-access.md#open-argo-cd) meanwhile.
  - **Your email address shows in Terraform's output.** Its role has the address in its ID, which Terraform prints as `[id=…]` even though the variable is sensitive. Before sharing the output of `terraform/gke`, remove those: `... | sed 's/\[id=.*//'`.
  - **New client secret.** Start the command below in a terminal, **then** copy the secret in the Cloud console, paste it there and press Enter; nothing shows. In that order, because copying the command replaces the clipboard. Then add 1 to `argocd_iap_secret_revision` in `terraform/cluster/argocd_access.tf` and apply that folder. Sign in from a private window, and only then disable the old secret in the console. Never paste it into a file, a chat or a pull request. While the newest version is missing or disabled, no plan of `terraform/cluster` works.

    ```bash
    read -rs S; if [[ $S == GOCSPX-* ]]; then printf %s "$S" | gcloud secrets versions add cashight-argocd-iap-client --project cashight --data-file=-; else echo "Not a Google client secret, nothing stored"; fi; unset S
    ```
- **TLS.** The API accepts TLS 1.2 and newer only: `google_compute_ssl_policy.api` (`RESTRICTED` profile), put on the Gateway by `gcpgatewaypolicy.yaml`. The web app has the same minimum through CloudFront's `TLSv1.2_2021`.
- **Content-Security-Policy.** CloudFront sends v1's policy with this stack's hosts (`local.csp` in `terraform/gke/frontend.tf`). The page may connect only to the API, Cognito and this stack's uploads and cost-exports buckets, so **a new host the browser calls must be added there first**. Inline scripts stay allowed because the static export's change every build. One `eval` violation per signed-in page is expected in the browser's Issues panel: Zod probes for `eval` and falls back when it is blocked.

## 10. Cost

Singapore, USD per month. Basis: 730 h, two `cashight-api` pods (one until 2026-12-06), each at 0.25 vCPU / 0.25 GiB (1 GiB ephemeral storage assumed), 1 node IP and 5 GiB Artifact Registry storage in the worst case. Traffic is one user in Vietnam; the worst case assumes 10 GiB/month outbound and 10 GiB/month inbound through the load balancer, and the same 10 GiB/month outbound as internet egress. Rates were pulled from the Cloud Billing Catalog API on 2026-12-01 (list prices, USD). "$/month" is best-worst; one figure means no uncertainty. "Spec §8 estimate" is the original figure; the last column is filled about 7 days after go-live (Billing Reports for project `cashight`, grouped by SKU, label `environment = v2-gke`).

| Item | SKU / source | Rate | Basis (730 h, 2 pods x 0.25 vCPU / 0.25 GiB) | $/month | Spec §8 estimate | Actual run rate |
|---|---|---|---|---:|---:|---:|
| GKE cluster management fee | Kubernetes Engine `CCD8-9BF1-090E`, "Autopilot Kubernetes Clusters" | $0.10/h | 730 h = 73.00, minus the free-tier credit of $74.40 | 0 | 0 | 0 (₫1,885,889 ≈ $73.00 gross, fully offset by the free-tier credit) |
| Autopilot pod CPU | Kubernetes Engine, "Autopilot Pod mCPU Requests (asia-southeast1)" | $0.000055 per mCPU-h | 2 x 250 mCPU x 730 h = 20.08 | 20.08 | 20.08 (10.04 per pod) | ₫517,710 (≈ $20.04) |
| Autopilot pod memory | Kubernetes Engine, "Autopilot Pod Memory Requests (asia-southeast1)" | $0.006073 per GiB-h | 2 x 0.25 GiB x 730 h = 2.22 | 2.22 | 2.22 (1.11 per pod) | ₫57,271 (≈ $2.22) |
| Autopilot ephemeral storage | Kubernetes Engine, "Autopilot Pod Ephemeral Storage Requests (asia-southeast1)" | $0.000068 per GiB-h | 2 x 1 GiB x 730 h = 0.10 | 0.10 | not listed | ₫6,461 (≈ $0.25); billed as "Autopilot SSD Pod Ephemeral Storage Requests", 2 GiB in total |
| Load balancer forwarding rules | Networking `E505-1604-58F8`, "Cloud Load Balancer Forwarding Rule Minimum Global" | $0.025/h (covers up to 5 rules; "Additional Global" is $0.010/h per rule beyond that) | 730 h = 18.25; the Gateway uses 2 rules | 18.25 | 18.3-19 (with data) | ₫471,454 (≈ $18.25) |
| Load balancer data processing | Networking, "Global External Application Load Balancer Inbound/Outbound Data Processing for Singapore (asia-southeast1)" | $0.009/GiB each way | 0 to 20 GiB (10 in + 10 out) x $0.009 = 0 to 0.18 | 0-0.18 | (in the line above) | ≈ ₫50 (≈ $0.00) |
| Static external IP (global, on the forwarding rule) | Compute Engine `6F81-5844-456A`, "Static Ip Charge in Singapore" (tiered $0 then $0.011/h) | $0.011/h | 730 h = 8.03 if billed. Settled 2026-12-15: not billed while in use by the forwarding rule | 0 | 0-3.7 | 0 (no "Static Ip Charge" SKU on the bill) |
| External IP on the Autopilot node | Compute Engine, "External IP Charge on a Standard VM" (global; $0 for the first 744 h, then $0.005/h) | $0.005/h | Best case 1 node = 0 (730 h < 744 h free). Worst case 1 node x 730 h x $0.005 = 3.65, assuming the 744 h free tier does not apply to Autopilot nodes; Autopilot may also run more than one node (each further node would add 3.65, not counted). Settled 2026-12-15: not billed to the customer | 0 | (in the line above) | 0 (no "External IP Charge" SKU on the bill) |
| Certificate Manager | Certificate Manager `7766-403C-6D6E`, "Certificates usage" (global) | $0 for the first 100 certificates, then $0.20 each | 1 certificate = 0 | 0 | 0 | 0 |
| Artifact Registry storage | Artifact Registry `149C-F9EC-3994`, "Artifact Registry Storage" | $0 for the first 0.5 GiB, then $0.10/GiB-month | 0 to 5 GiB = 0 to 0.45 | 0-0.45 | 0-0.5 | 0 (0.02 GiB) |
| Cloud Logging | Spec §8 (50 GiB/project/month free); not re-checked in the catalog | $0 inside the free allotment | well under 50 GiB | 0 | 0 | 0 (2.3 GiB in 3 days) |
| Managed Service for Prometheus (Cloud Monitoring) | Cloud Monitoring `A4E4-DF03-CDB6`, "Prometheus Samples Ingested" | about $0.06 per million samples | Not in the original estimate. Autopilot's default kube-state, cAdvisor and kubelet metrics packages ingested 62.8M samples in the first 129.8 cluster-hours (≈ 11.6M a day). Trimmed to `SYSTEM_COMPONENTS` (free) on 2026-12-11, so the expected figure is now 0 | 0 (was ≈ 21) | not listed | ₫97,383 (≈ $3.77) for Dec 1–10, before the trim; 0 since (no Prometheus SKU on Dec 12–14) |
| Private Service Connect endpoint | Networking `6882-BFB0-B7E5`, "Networking Private Service Connect Partner Select End Point" | ≈ ₫258/h | Not in the original estimate. 1 endpoint x 730 h ≈ $7.30 gross, fully offset by a non-promotional (free-tier) credit. Probably the cluster's control-plane endpoint; not confirmed | 0 (7.30 gross) | not listed | 0 (₫188,579 ≈ $7.30 gross, offset) |
| Network Intelligence Center (3 resource-hour SKUs) | Networking `9BF8-CD36-F9B8`, `BDBA-22FA-3925`, `D9AD-28F8-05D8` | per resource-hour | Not in the original estimate. ≈ $10.95/month gross, fully offset by a non-promotional (free-tier) credit | 0 (10.95 gross) | not listed | 0 (₫282,885 ≈ $10.95 gross, offset) |
| Internet egress (premium tier, Singapore to Asia) | Compute Engine, "Network Internet Data Transfer Out from Singapore to Apac(Excluding Korea and Indonesia)" | $0.12/GiB (first 1 TiB) | 0 to 10 GiB x $0.12 = 0 to 1.20; the catalog has no free tier. Worst case uses the Asia-Pacific rate because traffic is one user in Vietnam; Indonesia ($0.19/GiB) and India ($0.14/GiB) rates are noted but not applied | 0-1.20 | < 1 | ≈ 0 |
| **Google subtotal** | | | | **40.65-42.48** | **41-45** | **₫1,053,342 (≈ $40.77)** |
| AWS items that stay: Lambdas, SQS, DynamoDB, S3, CloudFront, Route 53, ECR | Spec §8 | | | 2-5 | 2-5 | ≈ $0.001 for resources tagged `v2-gke`, `v2-gke-data` or `v2-workers` (S3 only; Lambda and SQS inside the free tier). DynamoDB and S3 data costs are counted under v1 since 2026-12-10 (§13) |
| New AWS web app hosting for `cashight.nghuy.link` (was `cashight-gcp`) | CloudFront inside the always-free 1 TB / 10 M requests, S3 (a few MB), ACM (free), Route 53 records (no new zone) | | | < 0.10 | < 0.1 | ≈ 0 (CloudFront inside the free tier) |
| **Total** | | | | **≈ 42.7-47.6** | **≈ 43-50** | **≈ $40.8** (plus the shared v1 items) |

**Second pod (decided 2026-12-06).** With one replica, Autopilot's node consolidation evicted the only API pod right after the first release, which can leave the API briefly without a backend. The overlay now runs two replicas with a `PodDisruptionBudget` (spec §4.4, `deploy/gke/base/pdb.yaml`), at +$11.20/month. With it, the best case ($40.65) is just over the $40 Google budget of spec §4.2, and the worst case ($54.16) is over the $45 stop line of plan Task 1; the worst case counts the two unverified IP lines in full. Decision: keep two replicas, set the Google budget to the two-pod worst case, about $55 (§11, approved 2026-12-06), and review this against the first Billing Report (about 7 days after go-live), which also settles the two IP lines. If the actual run rate stays above $45, either raise the budget and stop line or return to one replica (keeping the PodDisruptionBudget, which stops consolidation moving the pod but not node upgrades). The single-pod figures were: subtotal $29.45-42.96, total ≈ $31.5-48.

**Free-tier credit.** The $74.40/month credit covers the management fee of exactly one zonal or Autopilot cluster per billing account. If any other cluster runs on the same billing account, the second cluster fee is billed in full (+$73/month), as during a cluster move. Confirm in Billing, Reports that the credit is applied before relying on the $0 line. Confirmed 2026-12-15: with only promotional credits switched off, the "Autopilot Kubernetes Clusters" SKU nets to ₫0.

**Prometheus metrics (found 2026-12-11).** The Dec 1–10 Billing Report showed Cloud Monitoring at ₫97,383 (≈ $3.77), almost all of it "Prometheus Samples Ingested". The source is GKE Autopilot's default monitoring packages, which Managed Service for Prometheus bills per sample. The run rate was about $0.70 a day (≈ $21/month), which is about 40 % of the $55 budget. `terraform/cluster/cluster.tf` now sets `monitoring_config` to `SYSTEM_COMPONENTS` only. (Autopilot keeps the Dataplane V2 observability metrics on whatever is set. They are not billed, so the setting says `true` since 2026-12-28.) The trade-off is that the paid kube-state, kubelet and cAdvisor packages are gone. The free `kubernetes.io/*` system metrics (pod CPU, memory, restarts and network, and node usage) are still collected, and the Grafana dashboard reads them ([§16](#16-monitoring)). Neither the uptime check nor the API-down alert depends on them. The same report also showed Network Intelligence Center resource-hour SKUs at ₫59,701 (≈ $2.30) for Dec 1–10; the run-rate review (2026-12-15) found them, and the Private Service Connect endpoint, fully offset by non-promotional credits, so they cost nothing.

**Run-rate review (2026-12-15).** Billing Reports for project `cashight`, Dec 12–14 (the first full days after the Prometheus trim), grouped by SKU, with promotional credits (the welcome credit) switched off so the figures are what is paid once that credit is gone. Billing data lagged by a few hours (about 70 of 72 hours present), so each line is projected per hour x 730 h. The Google run rate is **≈ $40.77/month**, under the $45 stop line: **two API replicas stay**. Both formerly unverified IP lines are 0 (neither SKU appears on the bill). The uptime check is not billed (25,918 checks, ₫0). Gross of every credit the stack would cost about $132/month; the free-tier credits on the cluster fee, the Private Service Connect endpoint and Network Intelligence Center make up the difference, so a second cluster on the billing account would add the $73 cluster fee back. AWS (Cost Explorer, tag `Environment` = `v2-gke`, `v2-gke-data` or `v2-workers`, same days) is about $0.0001 for the three days.

**Argo CD (decided 2026-12-30).** Live since that day. It adds an estimated $17.00 a month, so the Google subtotal is expected to be about $58; the first bill will confirm it. The review line moves from $45 to $60: above it, reduce Argo CD's pod sizes or turn parts off. Design: [`2026-12-30-gitops-argocd-design.md`](./superpowers/specs/2026-12-30-gitops-argocd-design.md).

**Argo CD's name (decided 2026-12-30).** Expected to add $0: IAP is free for this use, and the first 5 forwarding rules share one price (2 now, 3 with it). Two clusters side by side have 6, so one more at $0.01 an hour. Its address costs about $7 a month while no Gateway uses it, so do not leave `argocd_public` off for long. To confirm on the first bill.

## 11. Google budget

The AWS side has its own budget, `cashight-account-monthly` ($50 a month over the whole account), in `terraform/shared/budget.tf`.

`terraform/gke/budget.tf`, off unless `enable_budget = true`: a monthly budget `cashight-gke` on the billing account, with alerts at 50, 90 and 100 % of actual spend, emailed to the billing account's administrators and users (no notification channel).

- **Filter: the whole project `cashight`,** net of credits (the free-tier credit offsets the cluster fee as on the bill). Not the `environment = gke` label: the load balancer the Gateway controller creates carries no such label, so a label filter would leave out about half the bill. The project holds nothing else (checked 2026-12-06); if anything is ever added to it, the budget counts that too.
- **Amount: 1,679,000 VND.** The billing account bills in VND and a budget's currency must match it. That is $65 at Google's rate of 25,834.5 VND per USD (2026-12-06); its dollar value moves with the rate. Raised from $55 on 2026-12-30 for Argo CD, estimated at $17 a month on top of the $40.77 run rate. Because the budget counts all credits, the welcome credit (about ₫7.5M left, expires 2027-03-02) keeps measured spend at ₫0 and no alert fires until that credit is used up or expires.
- **To enable:** set `enable_budget = true` and `billing_account = "XXXXXX-XXXXXX-XXXXXX"` in `terraform/gke/terraform.tfvars` (never committed), then `bash scripts/gke/apply.sh`. Whoever applies needs Billing Account Costs Manager (or Administrator) on the billing account. The Budget API's quota is billed to `cashight` (provider alias `google.billing`, `user_project_override`).

## 12. Acceptance record

### Before go-live (plan Task 10, 2026-12-06)

Run against the live stack before DNS: the API through the static IP `34.120.79.4` (`--connect-to`, from `scripts/gke/api-endpoint.sh`), the web app through the CloudFront domain. The API was at revision `746cfc47db` with 2 replicas and the PodDisruptionBudget (#194). The drain fix (#195, `SHUTDOWN_DELAY_MS` 45 s) was released afterwards; its row records that release.

| Check | Result |
|---|---|
| 1. Pods | Pass. 2 `cashight-api` pods `Running` on Autopilot nodes (`nap-` node pool, zones `asia-southeast1-b` and others; the cluster autoscaler moves them, see the last rows). Plan text revised: 2 pods, not 1 (#194). |
| 2. Gateway and certificate | Pass. Gateway `cashight` `Programmed=True`, address `34.120.79.4`. Certificate Manager certificate `cashight-v2-gke-api` `ACTIVE`, expires 2027-03-05. |
| 3. TLS and redirect | Pass. `/health` 200 `{"status":"ok","revision":"746cfc47db"}`; chain `api.cashight-gcp.nghuy.link` ← Google Trust Services WR3 ← GTS Root R1, verify code 0. `http://` → 301 to `https://api.cashight-gcp.nghuy.link:443/health`. |
| 4. Smoke and CORS | Pass. `smoke-serverless.mjs` with `SMOKE_SCOPE=api` and a minted smoke token: 11/11, including the authenticated capability and Cost Explorer AWS-then-CACHE checks; both summary routes 404. Preflight to `/statements`: `Origin: https://cashight-gcp.nghuy.link` → 204 with that origin in `Access-Control-Allow-Origin`; `Origin: https://cashight-v2.nghuy.link` → 204 with `https://cashight-gcp.nghuy.link` (the fixed origin, never the requester's), so a browser on v2 is refused. |
| 4a. Web app distribution | Pass. Through `d3gjc9sjygq5l8.cloudfront.net` with SNI `cashight-gcp.nghuy.link`: 200, certificate verifies, `index.html` (`<title>Cashight</title>`). Headers: HSTS (1 year, subdomains, preload), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin`, X-XSS-Protection. No Content-Security-Policy: the response headers policy does not set one (nor does v1's); noted, not a failure. |
| 5. Memory | Pass. After 12 dashboard loads (month, quarter, year, default; all 200): peak RSS (`VmHWM`) 111 MiB and 114 MiB, cgroup `memory.peak` 74 and 77 MiB, `kubectl top` 62 and 65 Mi. Under the 200 MiB line, so requests stay at 250m / 256Mi (an earlier stack measured 122 MiB). The image is distroless: read with `/nodejs/bin/node`, there is no `cat`. |
| 6. Logs | Pass. Cloud Logging, namespace `cashight`, 157 entries (10:46–12:47 UTC), all structured JSON (`request` 129, `listening` 15, `shutting down` 13). No `authorization`, `bearer` or JWT. The only 13–19-digit runs are inside `requestId` UUIDs; none in any other field. |
| Rolling release without 503 | Pass (2026-12-06). The release from #195 (run 47651068317, attempt 2) replaced both pods with revision `55cb7444` and went green: API smoke 11/11, web app smoke 8/8, workers `live` at version 8. A `/health` poll every 2 s through the static IP for the whole run: 42 samples, all 200 (17 on `746cfc47db`, then 25 on `55cb7444`). The load balancer logged no 5xx from 12:44 UTC on, through that rollout and attempt 1's rollback. Attempt 1 failed for another reason: a Cost Explorer `refresh` has a 5-minute cooldown per query (`REFRESH_COOLDOWN_SECONDS`, `backend/functions/cost-explorer-api/cache.ts`), and the hand-run smoke for check 4 had refreshed two minutes before, so the release smoke got `CACHE` (run 47649581202 failed the same way, 4 minutes after 47649555401). Do not run the full smoke by hand within 5 minutes of a release. |
| Pod churn | Observed. The cluster autoscaler moved the API pods twice (node scale-down at 12:43 and 12:45 UTC, a zone-a node that lived about 2 minutes); the PodDisruptionBudget kept one pod serving through each move. No further moves in the following 20 minutes. After the release both pods share one node in `asia-southeast1-b`: the zone spread is a preference (`ScheduleAnyway`) and Autopilot packed them. Re-check the move rate and placement in the first week after go-live. |

### Go-live (plan Task 11, 2026-12-06)

| Check | Result |
|---|---|
| `go-live.sh --check` | Pass, twice (from the feature branch and from `cashight-gke` after #198 and the green release 47661732095): every precondition held, and the plan was exactly the four creates (`aws_route53_record.api[0]`, `aws_route53_record.app["A"]`, `["AAAA"]`, `google_monitoring_uptime_check_config.api[0]`). |
| `go-live.sh` | Pass. 14:40:58–14:42:19 UTC (81 s): applied, both hostnames resolved at `ns-1777.awsdns-30.co.uk.` and at the local resolver, smoke through DNS 15/15 (API unauthenticated checks and the web app's 8), web app 200, uptime check listed. `terraform.tfvars` now has `dns_live = true`; a plain plan afterwards: no changes. |
| Through DNS | `https://api.cashight-gcp.nghuy.link/health` 200 from `34.120.79.4`, certificate verifies; `https://cashight-gcp.nghuy.link/` 200 over IPv6 (two CloudFront AAAA records); no AAAA for the API. v1 `https://cashight.nghuy.link/` still 200. |
| v1 token refused | The live allow-list (`COGNITO_CLIENT_IDS`) is `cashight-gcp-spa` and `cashight-smoke` only; v1's `cashight-spa` is not in it. All other clients in the pool (`cashight-spa`, `cashight-dev`) are browser-only (`code` flow, no secret), so the live request with a v1 token is part of the browser acceptance below. |
| Uptime check | Pass. `cashight-gcp-api-health` (`cashight-gcp-api-health-KGg6WqkLoO4`, GET `/health` every 60 s) passed from all 6 checker regions within 10 minutes of go-live, no failed sample up to 14:52 UTC: `apac-singapore`, `eur-belgium`, `sa-brazil-sao_paulo`, `usa-iowa`, `usa-oregon`, `usa-virginia` (`uptime_check/check_passed`, 48–57 samples each). No notification channel: a failure alerts no one (spec §12 question 3). |
| Browser acceptance | Pass (2026-12-06, run and reported by the owner): Google and Cognito sign-in at `https://cashight-gcp.nghuy.link` each return to the app; the TPBank and VIB sample PDFs upload and parse to the values in `CLAUDE.md` (through the `cashight-gcp` uploads bucket's CORS origin and the `cashight-gcp` workers); v1 sign-in at `https://cashight.nghuy.link` still works; a v1 `cashight-spa` access token is answered 401 by the GKE API. |

## 13. Shared data with v1

Decided 2026-12-10 by the owner: the GKE app shows the same bank statements and AWS invoices as v1, in both directions.

- **What is shared.** v1's DynamoDB table `cashight` and S3 bucket `cashight-statements`. The API (`deploy/gke/base/env.yaml`: `TABLE_NAME`, `STATEMENTS_BUCKET`) and both workers (`terraform/workers`, `local.shared_*`) use them, and their IAM grants point there (`terraform/gke/main.tf` and `terraform/workers/main.tf`, `local.shared_*`). `check-overlay.sh` compares the ConfigMap to the `shared_table_name` and `shared_statements_bucket_name` outputs of `terraform/gke`.
- **What stays this stack's own.** The uploads bucket and its notification, both parse queues, and the cost-exports bucket (`terraform/data`). An upload on GKE is parsed by GKE's workers and the result lands in v1's stores; an upload on v1 is parsed by v1's workers. The two pipelines never share a queue.
- **No sync job.** There is one copy of the data, so there is nothing to keep in step.
- **Cost Explorer cooldown is shared.** The `AWS_REFRESH#` cooldown records live in the shared table, so a refresh on either app starts the 5-minute cooldown for both. A release smoke within 5 minutes of a refresh on v1 gets `CACHE` and rolls back, as it already would after a refresh on GKE.
- **Never run the AWS invoice smoke against this stack.** `scripts/smoke-serverless.mjs` with `AWS_INVOICE_FIXTURE` set uploads a fixture invoice with `force: true` and then deletes that month, which would overwrite and delete a real invoice in the shared data. No workflow sets it.
- **Rollback.** Revert the change (env.yaml, both roots, `scripts/gke/check-manifests.sh`), apply `terraform/workers` and `terraform/gke`, and release. GKE then reads its own idle table and bucket again, which hold the 2026-12-09 snapshot.

## 14. Main domain (2026-12-17)

Plan: [`docs/superpowers/plans/2026-12-15-cashight-gke-main-domain.md`](./superpowers/plans/2026-12-15-cashight-gke-main-domain.md). The move was three PRs, applied in order:

1. **#228:** v1 (now `terraform/legacy/`, Infrastructure Deploy) drops `cashight.nghuy.link` and `api.cashight.nghuy.link` and keeps `cashight-old` and `next.cashight`.
2. **#229 (+ #231):** `terraform/data`, then `terraform/gke` locally, take the main names on the certificates issued in advance (#227) and delete the `cashight-gcp` names. #231 makes the uptime check replacement create-before-destroy, because Google refuses to delete a check an alert policy still uses.
3. **#230 (+ #232):** the overlay, release workflow and scripts move to the main names; merging releases. The first release failed and rolled back: `/health` answered the new revision once, then 404, while the new route hostname reached Google's front ends one by one. Re-running the release passed. #232 makes the release wait for 12 answers in a row (one minute, up to 10) before the smoke tests.

**What a reader should know.** Between the first and second applies the main names did not resolve. Until the release, `cashight.nghuy.link` served the previous web app build, which called the deleted `api.cashight-gcp` name. `cashight-old` worked throughout.

**Verified 2026-12-17:**
- Release 50092584298: green, including the 11 API smoke checks.
- `api.cashight.nghuy.link/health`: 200, certificate `CN=api.cashight.nghuy.link`.
- CORS: allows `https://cashight.nghuy.link`.
- The web app build calls only `https://api.cashight.nghuy.link`.
- The uptime check probes `api.cashight.nghuy.link`.
- `cashight-old.nghuy.link` and its API: still answer, CORS `https://cashight-old.nghuy.link`.
- The owner signed in with Google and Cognito at `https://cashight.nghuy.link`.

**Uploads verified 2026-12-19:** the owner replaced the November TPBank and VIB statements at `cashight.nghuy.link`. The first try timed out, because recording a month that already exists failed on a DynamoDB reserved word; #235 fixed it.

**Rollback.** v1 is retired, so first bring it back ([`v1-bring-back.md`](./v1-bring-back.md)). Then revert #230, #229 and #228 in that order; apply `terraform/gke` and `terraform/data` locally and `terraform/legacy` with Infrastructure Deploy; then dispatch Application Deploy with the latest green CI run. Expect the same order of outages as the move.

**v1 retired 2026-12-19**, on the owner's go and before the planned soak ended. See [`v1-bring-back.md`](./v1-bring-back.md) to bring it back.

## 15. Google billing export

The data root now needs Google Application Default Credentials as well as AWS credentials (see the login commands above). The US multi-region supports backfill from the start of the previous month. The Singapore region does not. Tables and partitions have no default expiration.

The dataset uses [Google-managed encryption](https://docs.cloud.google.com/billing/docs/how-to/export-data-bigquery-setup) to avoid a separate Cloud KMS key and grants. The Checkov exception for CKV_GCP_81 applies only to this dataset. Confirm that organization policy permits Google-managed keys for BigQuery before applying. A policy requiring customer-managed keys can block table creation even if dataset creation succeeds.

1. Confirm the BigQuery API is enabled in `cashight` before creating the dataset. The GKE root tracks API enablement but runs second. Review and apply `terraform/data` first, then review `terraform -chdir=terraform/gke plan` before running `bash scripts/gke/apply.sh`. The script regenerates and applies its plan without prompting. Expect one dataset, then the BigQuery service, project-level `roles/bigquery.jobUser` and dataset-level `READER` for the API workload. Keep the [dataset access resource](../terraform/gke/billing_access.tf) introduced in #243. The dataset IAM member resource rejected the Workload Identity principal.
2. With Billing Account Costs Manager or Billing Account Administrator access, open **Billing → Billing export → Standard usage cost → Edit settings**. Select project `cashight` and dataset `cashight_billing_export`, then save.
3. Allow up to five days for the first load. Check privately that the standard export table has rows. Its name contains the billing account ID, so keep it out of logs and public reports. Keep the Cloud Billing export service account as a dataset owner. Removing it stops delivery.

### Production rollout (2026-12-24)

[Release 51515104498](https://github.com/HuyNguyen260398/cashight/actions/runs/51515104498) deployed `44a0c56` from `main` with the repository variable `NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER=true`. The backend image, deployment and frontend jobs all passed.

| Check | Result |
|---|---|
| Delivery | Standard export enabled December 21. On December 24, one table held 42,378 rows spanning December 4–23 by Pacific usage date. November coverage remains unconfirmed. Treat earlier dates as unknown spend. |
| Workload Identity | A temporary pod using `cashight/cashight-api` could query the export. Creating a table there and reading a separate private dataset both failed with 403. The pod and test dataset were removed. |
| Access and logs | The owner verified that Google-federated requests to query, dimensions and export all returned 403 with `COGNITO_REAUTH_REQUIRED`. The December 22 audit found no new Google service accounts, no user-managed keys and no export table prefix in API logs since the API release. |
| Reconciliation | For December 7–13, all 20 comparisons across five services in Billing Reports passed within ₫1 per metric per service. The two additional services in Cashight had zero usage cost and credits. |
| Production API | The authenticated GCP query returned 200 from BigQuery and then 200 from cache. All seven service net totals and the four report totals matched the reconciled week within ₫1. The AWS query and cache check also passed. |
| Web | Both [GCP](https://cashight.nghuy.link/gcp/cost-explorer/) and [AWS](https://cashight.nghuy.link/aws/cost-explorer/) returned HTML and redirected signed-out browsers to sign-in without page errors. Signed-in visual verification passed on December 25 (see below). |

**Signed-in check (2026-12-25).** With a native Cognito session on the live site, the default report, line chart, SKU grouping, service filter, cached repeat query, empty month, both themes and a 638px window all rendered without console errors, and the AWS dashboard still loaded. December 7–13 showed the seven reconciled services with ₫888,081 usage cost and ₫0 net. CSV export and the BigQuery refresh button were not exercised. The export still began on December 4, with no November rows. The check found three issues, fixed in the same change as this note: the average counted days before the export began, applying a report could leave it scrolled out of view, and the graph subtitle showed "sku" in lowercase.

### Repeat the comparison

Use a closed week with data for all seven days. Run `LOCAL_GCP_COST_EXPLORER=real GCP_BILLING_PROJECT=cashight GCP_BILLING_DATASET=cashight_billing_export pnpm dev:local` with Application Default Credentials. Group by service. For the rollout week, the API range is `[2026-12-07, 2026-12-14)` in Pacific time.

In Billing Reports, select December 7–13 inclusive by usage date, all projects and services, grouped by service. Download one CSV with all savings and another with only promotional credits excluded. Match services across both files. Compare usage cost and net cost against the first report's usage cost and unrounded subtotal. Subtract the second unrounded subtotal from the first to get signed promotional credits. Sum savings programs and other savings in the second report for the remaining credits. Check any missing services individually. Keep both CSVs private.

### Rollback

Set the GitHub repository variable `NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER` to `false`, then dispatch [GKE Release](../.github/workflows/gke-release.yaml) on `main`. Wait for the frontend job to finish because the flag is compiled into the web app. Sign in with native Cognito, reload the GCP route and confirm it reports the feature is disabled. Verify the AWS dashboard still loads. This hides the dashboard only. The API authorization checks, billing export and stored data remain in place.

## 16. Monitoring

Designs: [the overview](./superpowers/specs/2026-12-26-gke-grafana-dashboard-design.md), [the three detail dashboards](./superpowers/specs/2026-12-29-grafana-detail-dashboards-design.md) and [AWS](./superpowers/specs/2026-12-29-aws-monitoring-design.md). The Google side adds $0/month: Google already collects these metrics for free, and Grafana Cloud Free only reads them. AWS charges a little for each read (see *Cost watch*). There is no Prometheus server or collector.

| Part | Where | Notes |
|---|---|---|
| Five dashboards | `terraform/monitoring` | One JSON file each in `dashboards/`. Edit them through a PR; the next apply overwrites changes saved in the browser |
| Google access | `terraform/gke/grafana_reader.tf` | Service account `cashight-grafana-reader`, Monitoring Viewer only. Its key exists only in the Grafana data source |
| AWS access | `terraform/data/grafana_reader.tf` | IAM role `cashight-grafana-reader`, which can only list and read CloudWatch metrics. Grafana assumes it with an external ID, so there is no AWS key |
| Alerts | `terraform/gke/monitoring.tf` | Google alert policies, emailed to `alert_email` like the API-down alert (§9), so they work without Grafana |
| Argo CD's emails | `terraform/cluster/argocd_email.tf` | Sent by Argo CD itself through Gmail, when it cannot do its work. See *Emails from Argo CD* |
| Upload alarms | `terraform/data/alarms.tf` | CloudWatch alarms on the parse queues, emailed through the SNS topic `cashight-security-alerts` (`terraform/shared`) |

Start with the overview. The links at the top of each dashboard lead to the others:

| Dashboard | File | Answers |
|---|---|---|
| Cashight GKE | `cashight-gke.json` | Is anything wrong? |
| Cashight API traffic | `cashight-traffic.json` | Is the API up, fast and error-free? How much of the 99.5% uptime target is left, and when does the certificate expire? |
| Cashight workload | `cashight-workload.json` | What do the pods use, against what they reserve and what Google recommends? |
| Cashight cluster | `cashight-cluster.json` | Are the nodes, scheduling and DNS healthy? |
| Cashight AWS | `cashight-aws.json` | Are uploads being processed? Was a sign-in refused? Is the web app serving without errors? |

The queries name the cluster `cashight-gke`. If a migration changes that name, change `cluster_name` in the four GKE files and in `tests/`.

Request and latency figures cover everything the load balancer answers: the API, the uptime probes, and internet scanners hitting the redirect or unknown hosts, which can far outnumber API requests. Only the AWS dashboard covers AWS. It opens on the last 7 days, because uploads are rare.

### First-time setup

After the PR is merged, with both clouds' credentials (top of this guide):

1. Preview the Google side: `terraform -chdir=terraform/gke plan`. Expect five creates: the service account, its role and three alert policies. Stop on anything else, above all a change to the cluster: the monitoring update of 2026-12-11 took over 10 minutes and restarted both API pods, with `/health` answering throughout. Then run `bash scripts/gke/apply.sh`, which plans again and applies **without asking**.
2. Open the Grafana Cloud stack, or create a free one in Singapore. Under *Administration → Users and access → Service accounts*, create an account with role Admin and a token. Copy `terraform/monitoring/terraform.tfvars.example` to `terraform.tfvars` (gitignored) and fill in the URL, the token and the CloudFront distribution ID.
3. Create the Google key:

   ```bash
   KEY_DIR=$(mktemp -d)
   gcloud iam service-accounts keys create "$KEY_DIR/key.json" --project cashight \
     --iam-account "$(terraform -chdir=terraform/gke output -raw grafana_reader_email)"
   echo "$KEY_DIR/key.json"
   ```

4. In Grafana, add a **Google Cloud Monitoring** data source. Name it exactly `Google Cloud Monitoring`, choose **Google JWT File**, upload the key, then **Save & test**. Then delete the local copy: `rm -r "$KEY_DIR"`.
5. Apply the dashboards:

   ```bash
   terraform -chdir=terraform/monitoring init
   terraform -chdir=terraform/monitoring apply
   ```

   Expect six creates: the folder and five dashboards. Every panel shows data; counts show 0 when there is nothing to report. The AWS dashboard stays empty until its data source exists (next section).
6. Test one email. In the Google Cloud console, open *Monitoring → Alerting*, edit the policy `cashight-gcp-memory-high` and select its condition:
   - Change the end of the query from `> 0.85` to `> 0.05`.
   - Click **Next**. **Retest window** is on this page, after the query; set it to the shortest option. Leave **Evaluation interval** at 1 minute, then save.
   - When the email arrives, set the query back to `> 0.85` and **Retest window** back to **10 min** by hand, or run `bash scripts/gke/apply.sh`.
   - Check that `terraform -chdir=terraform/gke plan` no longer lists the alert policy.

Done on 2026-12-26 with the overview alone: all ten panels showed data, a second plan of the dashboard root showed no changes, and the test email arrived. The policy was restored and checked against the plan.

### Connecting Grafana to AWS

1. In Grafana, add a **CloudWatch** data source and name it exactly `CloudWatch`. Under **Authentication Provider**, choose **Grafana Assume Role**. The page shows Grafana's AWS account ID and your external ID.
2. Put both in `terraform/data/terraform.tfvars` (gitignored; create it if needed). They stay out of the repository:

   ```hcl
   grafana_aws_account_id = "<Grafana's account ID>"
   grafana_external_id    = "<external ID>"
   ```

3. Run `terraform -chdir=terraform/data plan`. Expect two creates, the role and its policy, then `apply`.
4. Enter the role in **Assume Role ARN** and `ap-southeast-1` as the **Default Region**, then **Save & test**. The role's ARN: `terraform -chdir=terraform/data output -raw grafana_reader_role_arn`.

The test also tries to read logs, which the role forbids. So it reports an error overall, and that is expected as long as its first line says the metrics API was queried successfully.

To cut off Grafana's access, empty the two values and apply again: the role is deleted, and only the AWS dashboard stops.

### Alerts and first checks

| Policy | Fires when | Check first |
|---|---|---|
| `cashight-gcp-pod-restarting` | A pod restarts 3 or more times in 15 minutes | `kubectl -n cashight describe pod <pod>`, then `kubectl -n cashight logs <pod> --previous` |
| `cashight-gcp-memory-high` | A pod is above 85% of its memory limit for 10 minutes | `kubectl -n cashight top pods`; the limit is in `deploy/gke/base/deployment.yaml` |
| `cashight-gcp-api-5xx` | The load balancer answers about 3 or more 5xx in 10 minutes (sampled) | The load balancer log (§8), then the API pods' logs |

Google samples the load balancer metric, so small counts are estimates: in 14 days of 4xx, a burst of 1–5 requests read as 0 or 8. One 5xx may send an email and a few may be missed; a sustained failure still alerts. The load balancer log (§8) has every request.

The CloudWatch alarms watch uploads:

| Alarm | Fires when | Check first |
|---|---|---|
| `cashight-gcp-parse-dlq-messages`, `cashight-gcp-invoice-parse-dlq-messages` | A PDF failed three times and is in the dead-letter queue, which deletes it after 14 days | The worker's log, `/aws/lambda/cashight-gcp-parser-worker` or `/aws/lambda/cashight-gcp-invoice-parser-worker` (kept 7 days, so look soon) |
| `cashight-gcp-parse-stuck`, `cashight-gcp-invoice-parse-stuck` | A PDF has waited 30 minutes in the queue | Whether the worker still takes messages: `aws lambda list-event-source-mappings --function-name <worker>:live` should say `Enabled` |

After fixing the cause, send the dead-letter messages back to the queue they came from:

```bash
QUEUE=cashight-gcp-parse   # or cashight-gcp-invoice-parse
DLQ_URL=$(aws sqs get-queue-url --queue-name "$QUEUE-dlq" --query QueueUrl --output text)
aws sqs start-message-move-task --source-arn "$(aws sqs get-queue-attributes --queue-url "$DLQ_URL" \
  --attribute-names QueueArn --query Attributes.QueueArn --output text)"
```

The alarm goes back to OK by itself once the queue is empty. A file the app itself rejects, such as one from an unsupported bank, shows its error in the app and raises no alarm.

### Emails from Argo CD

| The subject says | Meaning | Check first |
|---|---|---|
| could not be updated | Applying a commit of the branch `deploy` failed. Sent once per commit | The release's run on GitHub, which goes back by itself; then `kubectl -n argocd describe application cashight` |
| is not healthy | The API is degraded, for example because new pods do not start | `kubectl -n cashight get pods`, then their events |
| cannot be compared with Git | Argo CD cannot read GitHub or the cluster | <https://www.githubstatus.com>; it recovers by itself. Until then no release gets through |

If the whole cluster or Argo CD is down, no such email comes: the API-down alert (§9) covers the API.

**Setup,** once per cluster. Without it Argo CD works, but sends nothing.

1. Create `terraform/cluster/terraform.tfvars` (gitignored) with the address that gets the emails: `alert_email = "<address>"`.
2. In the Google account that sends them, create an app password at <https://myaccount.google.com/apppasswords>. This needs 2-Step Verification.
3. Store the login, in a terminal. It asks for both values, so neither ends up in the shell history:

   ```bash
   printf 'Gmail address: '; read -r MAIL_USER; printf 'App password (not shown): '; read -rs MAIL_PASS; echo
   kubectl -n argocd create secret generic argocd-notifications-secret \
     --from-file=email-username=<(printf %s "$MAIL_USER") \
     --from-file=email-password=<(printf %s "$MAIL_PASS" | tr -d '[:space:]')
   unset MAIL_USER MAIL_PASS
   ```

4. Plan, show and, with a yes, apply: `bash scripts/gke/apply-cluster.sh <name>`.
5. Send a test email:

   ```bash
   kubectl -n argocd exec deploy/argocd-notifications-controller -- \
     argocd admin notifications template notify health-degraded cashight -n argocd --recipient email:<address>
   ```

**To change the password,** delete the Secret (`kubectl -n argocd delete secret argocd-notifications-secret`) and repeat step 3; Argo CD notices by itself. Revoke the old app password in the Google account. **To stop the emails,** set `alert_email = ""` and apply.

### Rotating the Google key

1. Create a new key (step 3 above).
2. Upload it in the data source, then **Save & test** and delete the local copy.
3. List the keys with `gcloud iam service-accounts keys list --managed-by=user --project cashight --iam-account <email>` and delete the old one with `gcloud iam service-accounts keys delete <key id>` and the same options, without `--managed-by`.

If a key leaks, delete it first; only the dashboards stop.

### Cost watch

- Google bills Monitoring API reads above 1M time series a month ($0.50 per million). The dashboards refresh every 5 minutes for that reason. Check Billing Reports a week after setup (due about 2027-01-02).
- Google plans to bill alerting from September 2027 at the earliest: $0.35 a month per metric reference, about $1 for these three, plus a small read charge. Review them then; Grafana-side alerts are the fallback.
- AWS charges $0.01 per 1,000 metrics read. The AWS dashboard reads 17 every 5 minutes while it is open: about $0.12 a month at two hours a day, or $1.50 if it is never closed. The four upload alarms are free: AWS includes 10.
