# v2 on GKE

## 1. Overview

v2-on-GKE is the always-on variant of Cashight's v2 architecture. The web app is served at `cashight-gcp.nghuy.link` from AWS CloudFront (S3 origin). The API is served at `api.cashight-gcp.nghuy.link` by a GKE Autopilot cluster, `cashight-v2-gke`, in Google Cloud project `cashight` (Singapore, `asia-southeast1`). The data plane (S3, DynamoDB, SQS, the worker Lambdas) stays on AWS.

Design: [`docs/superpowers/specs/2026-12-01-cashight-v2-gke-design.md`](./superpowers/specs/2026-12-01-cashight-v2-gke-design.md). Plan: [`docs/superpowers/plans/2026-12-01-cashight-v2-gke.md`](./superpowers/plans/2026-12-01-cashight-v2-gke.md).

Sections 2-9 (architecture, bring-up, operations, acceptance) are written in plan Task 13; this file currently holds only the overview and the cost record (§10), which is recorded before anything is billed.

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
