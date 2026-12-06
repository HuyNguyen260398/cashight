# v2 on GKE

## 1. Overview

v2-on-GKE is the always-on variant of Cashight's v2 architecture. The web app is served at `cashight-gcp.nghuy.link` from AWS CloudFront (S3 origin). The API is served at `api.cashight-gcp.nghuy.link` by a GKE Autopilot cluster, `cashight-v2-gke`, in Google Cloud project `cashight` (Singapore, `asia-southeast1`). The data plane (S3, DynamoDB, SQS, the worker Lambdas) stays on AWS.

Design: [`docs/superpowers/specs/2026-12-01-cashight-v2-gke-design.md`](./superpowers/specs/2026-12-01-cashight-v2-gke-design.md). Plan: [`docs/superpowers/plans/2026-12-01-cashight-v2-gke.md`](./superpowers/plans/2026-12-01-cashight-v2-gke.md).

Sections 2-9 (architecture, bring-up, operations, acceptance) are written in plan Task 13; this file currently holds the overview, the rollback (§5), the cost record (§10), which is recorded before anything is billed, and the acceptance record (§12).

## 5. Rollback

Not run in production. Two kinds, both from the workstation with the credentials of `scripts/v2-gke/apply.sh`.

**Take the stack off DNS.** Set `dns_live = false` in `terraform/v2-gke/terraform.tfvars`, then run `bash scripts/v2-gke/apply.sh`. The plan removes `aws_route53_record.api[0]` (`api.cashight-gcp.nghuy.link`), `aws_route53_record.app["A"]` and `["AAAA"]` (`cashight-gcp.nghuy.link`) and the uptime check `cashight-gcp-api-health`, and nothing else: read it before it applies. The API keeps serving through the static IP, and the web app through the CloudFront domain, so `go-live.sh` can put it back. Resolvers that cached the records keep them for up to the TTL (60 s for the API; the aliases follow CloudFront's). `dns_live` must stay in `terraform.tfvars`: `go-live.sh` writes it there because a plan without it would remove the records. `teardown.sh` refuses while `dns_live` is true.

**A bad release.** The release workflow rolls a failed release back itself (`scripts/v2-minimal/rollback.sh`: the Deployment's previous revision and both workers' `live` aliases; drilled 2026-12-06, run 47644260089). For a bad release that passed its checks, dispatch `v2-gke-release.yaml` at a known-good commit (`gh workflow run v2-gke-release.yaml --ref <known-good branch or tag>`), or revert the commit on `cashight-gke` and merge, which starts a release. Do not hand-run the full smoke suite within 5 minutes of a release: a Cost Explorer refresh has a 5-minute cooldown per query, and the release's smoke check then fails.

## 10. Cost

Singapore, USD per month. Basis: 730 h, two `cashight-api` pods (one until 2026-12-06), each at 0.25 vCPU / 0.25 GiB (1 GiB ephemeral storage assumed), 1 node IP and 5 GiB Artifact Registry storage in the worst case. Traffic is one user in Vietnam; the worst case assumes 10 GiB/month outbound and 10 GiB/month inbound through the load balancer, and the same 10 GiB/month outbound as internet egress. Rates were pulled from the Cloud Billing Catalog API on 2026-12-01 (list prices, USD). "$/month" is best-worst; one figure means no uncertainty. "Spec §8 estimate" is the original figure; the last column is filled about 7 days after go-live (Billing Reports for project `cashight`, grouped by SKU, label `environment = v2-gke`).

| Item | SKU / source | Rate | Basis (730 h, 2 pods x 0.25 vCPU / 0.25 GiB) | $/month | Spec §8 estimate | Actual run rate |
|---|---|---|---|---:|---:|---:|
| GKE cluster management fee | Kubernetes Engine `CCD8-9BF1-090E`, "Autopilot Kubernetes Clusters" | $0.10/h | 730 h = 73.00, minus the free-tier credit of $74.40 | 0 | 0 | |
| Autopilot pod CPU | Kubernetes Engine, "Autopilot Pod mCPU Requests (asia-southeast1)" | $0.000055 per mCPU-h | 2 x 250 mCPU x 730 h = 20.08 | 20.08 | 20.08 (10.04 per pod) | |
| Autopilot pod memory | Kubernetes Engine, "Autopilot Pod Memory Requests (asia-southeast1)" | $0.006073 per GiB-h | 2 x 0.25 GiB x 730 h = 2.22 | 2.22 | 2.22 (1.11 per pod) | |
| Autopilot ephemeral storage | Kubernetes Engine, "Autopilot Pod Ephemeral Storage Requests (asia-southeast1)" | $0.000068 per GiB-h | 2 x 1 GiB x 730 h = 0.10 | 0.10 | not listed | |
| Load balancer forwarding rules | Networking `E505-1604-58F8`, "Cloud Load Balancer Forwarding Rule Minimum Global" | $0.025/h (covers up to 5 rules; "Additional Global" is $0.010/h per rule beyond that) | 730 h = 18.25; the Gateway uses 2 rules | 18.25 | 18.3-19 (with data) | |
| Load balancer data processing | Networking, "Global External Application Load Balancer Inbound/Outbound Data Processing for Singapore (asia-southeast1)" | $0.009/GiB each way | 0 to 20 GiB (10 in + 10 out) x $0.009 = 0 to 0.18 | 0-0.18 | (in the line above) | |
| Static external IP (global, on the forwarding rule) | Compute Engine `6F81-5844-456A`, "Static Ip Charge in Singapore" (tiered $0 then $0.011/h) | $0.011/h | 730 h = 8.03 if billed. **Unverified**: the catalog does not say whether an address in use by a forwarding rule is charged | 0-8.03 | 0-3.7 | |
| External IP on the Autopilot node | Compute Engine, "External IP Charge on a Standard VM" (global; $0 for the first 744 h, then $0.005/h) | $0.005/h | Best case 1 node = 0 (730 h < 744 h free). Worst case 1 node x 730 h x $0.005 = 3.65, assuming the 744 h free tier does not apply to Autopilot nodes; Autopilot may also run more than one node (each further node would add 3.65, not counted). **Unverified**: the catalog does not say whether Autopilot node IPs are billed to the customer | 0-3.65 | (in the line above) | |
| Certificate Manager | Certificate Manager `7766-403C-6D6E`, "Certificates usage" (global) | $0 for the first 100 certificates, then $0.20 each | 1 certificate = 0 | 0 | 0 | |
| Artifact Registry storage | Artifact Registry `149C-F9EC-3994`, "Artifact Registry Storage" | $0 for the first 0.5 GiB, then $0.10/GiB-month | 0 to 5 GiB = 0 to 0.45 | 0-0.45 | 0-0.5 | |
| Cloud Logging | Spec §8 (50 GiB/project/month free); not re-checked in the catalog | $0 inside the free allotment | well under 50 GiB | 0 | 0 | |
| Internet egress (premium tier, Singapore to Asia) | Compute Engine, "Network Internet Data Transfer Out from Singapore to Apac(Excluding Korea and Indonesia)" | $0.12/GiB (first 1 TiB) | 0 to 10 GiB x $0.12 = 0 to 1.20; the catalog has no free tier. Worst case uses the Asia-Pacific rate because traffic is one user in Vietnam; Indonesia ($0.19/GiB) and India ($0.14/GiB) rates are noted but not applied | 0-1.20 | < 1 | |
| **Google subtotal** | | | | **40.65-54.16** | **41-45** | |
| AWS items that stay: Lambdas, SQS, DynamoDB, S3, CloudFront, Route 53, ECR | Spec §8 | | | 2-5 | 2-5 | |
| New AWS web app hosting for `cashight-gcp.nghuy.link` | CloudFront inside the always-free 1 TB / 10 M requests, S3 (a few MB), ACM (free), Route 53 records (no new zone) | | | < 0.10 | < 0.1 | |
| **Total** | | | | **≈ 42.7-59.3** | **≈ 43-50** | |

**Second pod (decided 2026-12-06).** With one replica, Autopilot's node consolidation evicted the only API pod right after the first release, which can leave the API briefly without a backend. The overlay now runs two replicas with a `PodDisruptionBudget` (spec §4.4, `deploy/cashight/overlays/v2-gke/pdb.yaml`), at +$11.20/month. With it, the best case ($40.65) is just over the $40 Google budget of spec §4.2, and the worst case ($54.16) is over the $45 stop line of plan Task 1; the worst case counts the two unverified IP lines in full. Decision: keep two replicas, and review this against the first Billing Report (about 7 days after go-live), which also settles the two IP lines. If the actual run rate stays above $45, either raise the budget and stop line or return to one replica (keeping the PodDisruptionBudget, which stops consolidation moving the pod but not node upgrades). The single-pod figures were: subtotal $29.45-42.96, total ≈ $31.5-48.

**Free-tier credit.** The $74.40/month credit covers the management fee of exactly one zonal or Autopilot cluster per billing account. If any other cluster runs on the same billing account, the cluster fee for `cashight-v2-gke` is billed in full (+$73/month). Confirm in Billing, Reports that the credit is applied to `cashight-v2-gke` before relying on the $0 line.

**Still to settle after the first bill.** Two lines cannot be decided from the catalog and are recorded as unverified: whether a static IP in use by a forwarding rule is charged, and whether Autopilot node external IPs are billed to the customer. Read them off the first Billing Report grouped by SKU and replace the ranges above with the actual figure.

## 12. Acceptance record

### Before go-live (plan Task 10, 2026-12-06)

Run against the live stack before DNS: the API through the static IP `34.120.79.4` (`--connect-to`, from `scripts/v2-gke/api-endpoint.sh`), the web app through the CloudFront domain. The API was at revision `746cfc47db` with 2 replicas and the PodDisruptionBudget (#194). The drain fix (#195, `SHUTDOWN_DELAY_MS` 45 s) was released afterwards; its row records that release.

| Check | Result |
|---|---|
| 1. Pods | Pass. 2 `cashight-api` pods `Running` on Autopilot nodes (`nap-` node pool, zones `asia-southeast1-b` and others; the cluster autoscaler moves them, see the last rows). Plan text revised: 2 pods, not 1 (#194). |
| 2. Gateway and certificate | Pass. Gateway `cashight` `Programmed=True`, address `34.120.79.4`. Certificate Manager certificate `cashight-v2-gke-api` `ACTIVE`, expires 2027-03-05. |
| 3. TLS and redirect | Pass. `/health` 200 `{"status":"ok","revision":"746cfc47db"}`; chain `api.cashight-gcp.nghuy.link` ← Google Trust Services WR3 ← GTS Root R1, verify code 0. `http://` → 301 to `https://api.cashight-gcp.nghuy.link:443/health`. |
| 4. Smoke and CORS | Pass. `smoke-serverless.mjs` with `SMOKE_SCOPE=api` and a minted smoke token: 11/11, including the authenticated capability and Cost Explorer AWS-then-CACHE checks; both summary routes 404. Preflight to `/statements`: `Origin: https://cashight-gcp.nghuy.link` → 204 with that origin in `Access-Control-Allow-Origin`; `Origin: https://cashight-v2.nghuy.link` → 204 with `https://cashight-gcp.nghuy.link` (the fixed origin, never the requester's), so a browser on v2 is refused. |
| 4a. Web app distribution | Pass. Through `d3gjc9sjygq5l8.cloudfront.net` with SNI `cashight-gcp.nghuy.link`: 200, certificate verifies, `index.html` (`<title>Cashight</title>`). Headers: HSTS (1 year, subdomains, preload), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin`, X-XSS-Protection. No Content-Security-Policy: the response headers policy does not set one (nor does v1's); noted, not a failure. |
| 5. Memory | Pass. After 12 dashboard loads (month, quarter, year, default; all 200): peak RSS (`VmHWM`) 111 MiB and 114 MiB, cgroup `memory.peak` 74 and 77 MiB, `kubectl top` 62 and 65 Mi. Under the 200 MiB line, so requests stay at 250m / 256Mi (v2-minimal measured 122 MiB). The image is distroless: read with `/nodejs/bin/node`, there is no `cat`. |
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

