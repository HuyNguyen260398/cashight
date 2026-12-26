# GKE monitoring with Grafana Cloud: design

Status: approved by the owner, 2026-12-26.

## Intent

Watch the production GKE cluster `cashight-v2-gke` in Grafana, with our own dashboard and a few alerts, at the least cost.

## Goals

- One Grafana dashboard for cluster and API health, kept as code in this repository.
- Email alerts for restarts, high memory and 5xx errors, next to the existing API-down alert.
- $0/month added (Google run rate today: about $41/month).

## Non-goals

- Per-route API metrics, traces, logs in Grafana, or the AWS Lambda parse workers. Possible later steps.
- A Prometheus server or collector, and Slack alerts.
- Changes to `terraform/grafana/`. It belongs to the retired EKS stack, whose scripts and tests use it.

## Must not happen

- A new billed metric source, such as turning the paid GKE metrics packages back on.
- A Google key in Git, Terraform state, a plan file or CI.

## Approaches

| Approach | Added cost/month | Result |
|---|---|---|
| **A. Grafana Cloud Free reads Google Cloud Monitoring** | $0 | **Chosen by the owner, 2026-12-26** |
| B. A plus a collector pod in GKE | ~$3 | Real Prometheus storage; only needed for custom metrics or community dashboards |
| C–F. AWS managed, EC2, in-cluster, Google managed Prometheus | ~$12–24 | More cost or more to run |

## Design

```
GKE + load balancer + uptime check
        │ free Google metrics (already collected)
        ▼
Google Cloud Monitoring ──► alert policies ──► email (existing channel)
        ▲
        │ read-only key
Grafana Cloud Free ──► dashboard "Cashight GKE"
```

### Google access

- A new service account, `cashight-grafana-reader`, with only `roles/monitoring.viewer`, in `terraform/v2-gke`.
- The owner creates its JSON key by hand, pastes it into a Google Cloud Monitoring data source in Grafana, then deletes the local file. Terraform never handles the key.
- **Why a key:** Grafana Cloud's keyless option works only for a signed-in user and requires Grafana sign-in through our own identity provider. That is too much setup for one user.
- A leaked key exposes metric data for the project, not statements or the cluster. Rotate it by creating a new key, updating the data source and deleting the old key.

### Dashboard

A new Terraform root, `terraform/v2-gke-grafana`, holds a folder and the dashboard JSON. It finds the data source by name. It is applied from the workstation; CI only formats, validates, tests and lints it.

| Panel | Metric (PromQL name) |
|---|---|
| API up (regions passing, of 6) | `monitoring_googleapis_com:uptime_check_check_passed{monitored_resource="uptime_url"}` |
| Pods running | `kubernetes_io:container_uptime` |
| Restarts, 24 h | `kubernetes_io:container_restart_count` |
| 5xx, 24 h | `loadbalancing_googleapis_com:https_request_count{response_code_class="500"}` |
| CPU vs limit | `kubernetes_io:container_cpu_limit_utilization` |
| Memory vs limit | `kubernetes_io:container_memory_limit_utilization{memory_type="non-evictable"}` |
| Requests by status class | `loadbalancing_googleapis_com:https_request_count` |
| Load balancer latency p95 | `loadbalancing_googleapis_com:https_total_latencies_bucket` |
| Node CPU and memory | `kubernetes_io:node_{cpu,memory}_allocatable_utilization` |
| Pod network in and out | `kubernetes_io:pod_network_{received,sent}_bytes_count` |

- Checked live on 2026-12-26: every metric returned data except 5xx, which had none to report. The 5xx panel must show 0, not "No data".
- Refresh every 5 minutes by default. Google's first 1M time series read per month are free, then $0.50 per million.
- Request counts include the uptime probes, so they are not user traffic alone.

### Alerts

Added to `terraform/v2-gke/monitoring.tf`, using the existing email channel and the same `dns_live` and `alert_email` switch.

| Alert | Fires when |
|---|---|
| Pod restarting | A `cashight` pod restarts 3 or more times in 15 minutes |
| Memory high | A `cashight` pod stays above 85% of its memory limit for 10 minutes |
| API 5xx | The load balancer returns 3 or more 5xx responses in 10 minutes |

- **Why Google and not Grafana:** the email channel already works, and alerts keep working if Grafana or its key fails.
- Google plans to charge for alerting from September 2027 at the earliest ($0.35 per metric reference per month, about $1 for these three, plus a small read charge). Review then; Grafana-side alerts are the fallback.
- The load balancer metric is sampled, so small 5xx counts are estimates: one error may alert and a few may be missed (found in review, 2026-12-26). An exact count needs the load balancer logs.
- 5xx uses a count, not a percentage, because steady uptime probes would dilute a percentage.

## Acceptance

- Every panel shows live data (5xx shows 0), and the dashboard survives a second `terraform plan` with no changes.
- Each alert query is valid against the live project, and one test email arrives from a temporarily lowered threshold.
- `terraform test` covers the reader's single role and the three alerts; CI covers the new root.
- After a week, Billing Reports show no new Cloud Monitoring charge.
- `docs/v2-gke.md` gains a monitoring section with setup and key rotation, and its statement that pod metrics are gone is corrected.

## Owner's manual steps

1. Confirm the Grafana Cloud stack still exists, or create a free one in Singapore, and create a Terraform service account token.
2. Create the Google key and paste it into the Grafana data source.
3. Apply `terraform/v2-gke`, then `terraform/v2-gke-grafana`, after the PR is merged.

## Left to the builder

Panel layout, exact PromQL windows, file names inside the new root, and how the dashboard JSON receives the data source ID.
