# GKE Grafana Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show production GKE health in a Grafana Cloud dashboard kept as code, and email the owner about restarts, high memory and 5xx errors, for $0/month.

**Architecture:** Grafana Cloud Free reads Google Cloud Monitoring through a read-only service account key that only the owner handles. The alerts are Google alert policies on the existing email channel. A new Terraform root holds only the Grafana folder and dashboard.

**Tech Stack:** Terraform 1.15.2 (`hashicorp/google`, `grafana/grafana ~> 4.47.0`), PromQL on Cloud Monitoring, Grafana Cloud.

**Spec:** [`docs/superpowers/specs/2026-12-26-gke-grafana-dashboard-design.md`](../specs/2026-12-26-gke-grafana-dashboard-design.md)

## Global Constraints

- $0/month added. Never change `monitoring_config` in `terraform/v2-gke/cluster.tf` or add a scrape target.
- No Google key in Git, Terraform state, a plan file or CI. No `google_service_account_key` resource.
- The reader's only role is `roles/monitoring.viewer`.
- Do not change `terraform/grafana/`.
- Never apply unmerged Terraform. The owner runs every apply from the workstation; CI never applies.
- Never commit a real email address, token or Grafana stack URL.
- Every `kubernetes_io:container_*` and `kubernetes_io:pod_*` query filters on `cluster_name="cashight-v2-gke",namespace_name="cashight"`; node queries filter on the cluster only.
- Work on branch `feat/gke-grafana-dashboard`, PR into `main`.

## Review Focus

1. No 5xx responses: the panel shows 0, not "No data" (Task 2 test).
2. Pods replaced by a release: old pods still report series for a day, so the restart figure is one total, not 28 entries (Task 2 test).
3. No `alert_email`, or DNS off: the plan succeeds with no new alerts (Task 1 test).
4. A dashboard left open all day: refresh is 5 minutes, to stay inside the 1M free reads (Task 2 test).
5. Another Google Cloud data source in the stack: the dashboard selects only the one named `Google Cloud Monitoring` (Task 2 test).

---

### Task 1: Reader identity and alerts

**Files:**
- Create: `terraform/v2-gke/grafana_reader.tf`
- Modify: `terraform/v2-gke/monitoring.tf`, `terraform/v2-gke/outputs.tf`
- Test: `terraform/v2-gke/tests/v2_gke.tftest.hcl`

**Interfaces:**
- Consumes: `local.api_down_alert`, `google_monitoring_notification_channel.email[0]`, `local.api_hostname`.
- Produces: `google_service_account.grafana_reader`; output `grafana_reader_email`; `google_monitoring_alert_policy.gke`, a `for_each` with keys `pod-restarting`, `memory-high`, `api-5xx`.

- [ ] **Step 1: Write the failing tests**

`run "grafana_reader_is_read_only"` (plan) asserts:

```hcl
google_service_account.grafana_reader.account_id == "cashight-grafana-reader" &&
google_project_iam_member.grafana_reader.role == "roles/monitoring.viewer"
```

`run "gke_alerts"` reuses the variables and channel override of `run "api_down_alert"` and asserts:

```hcl
toset(keys(google_monitoring_alert_policy.gke)) == toset(["pod-restarting", "memory-high", "api-5xx"])

alltrue([for p in google_monitoring_alert_policy.gke :
  one(p.notification_channels) == "projects/cashight/notificationChannels/111"])

{ for k, p in google_monitoring_alert_policy.gke : k => [
  one(p.conditions[0].condition_prometheus_query_language).query,
  one(p.conditions[0].condition_prometheus_query_language).duration,
] } == {
  "pod-restarting" = ["max by (pod_name) (increase(kubernetes_io:container_restart_count{cluster_name=\"cashight-v2-gke\",namespace_name=\"cashight\"}[15m])) > 2.5", "0s"]
  "memory-high"    = ["max by (pod_name) (kubernetes_io:container_memory_limit_utilization{cluster_name=\"cashight-v2-gke\",namespace_name=\"cashight\",memory_type=\"non-evictable\"}) > 0.85", "600s"]
  "api-5xx"        = ["sum(increase(loadbalancing_googleapis_com:https_request_count{response_code_class=\"500\"}[10m])) > 2.5", "0s"]
}
```

Add `length(google_monitoring_alert_policy.gke) == 0` to the existing runs `no_alert_before_go_live` and `no_alert_without_an_address`.

- [ ] **Step 2: Run them and see them fail**

Run: `cd terraform/v2-gke && terraform init -backend=false && terraform test`
Expected: FAIL, undeclared resources. If this directory is already initialised with the real backend, skip `init`.

- [ ] **Step 3: Implement**

- `grafana_reader.tf`: the service account and a non-authoritative `google_project_iam_member.grafana_reader`. A comment says the key is made by hand and why no key resource exists.
- `monitoring.tf`: one `google_monitoring_alert_policy.gke` with `for_each = local.api_down_alert ? local.gke_alerts : {}`. Display names are `cashight-gcp-<key>`, evaluation interval `60s`, auto-close `1800s`. Thresholds are written `> 2.5` because `increase()` can return fractions. Each policy's documentation names what to check first and links `docs/v2-gke.md` section 16.
- `outputs.tf`: `grafana_reader_email`.

- [ ] **Step 4: Run the checks**

Run: `terraform fmt -recursive && terraform validate && terraform test`
Expected: all runs pass.

- [ ] **Step 5: Commit**

`feat(v2-gke): add Grafana reader identity and GKE alerts`. Include the spec and this plan.

### Task 2: Dashboard root and CI

**Files:**
- Create: `terraform/v2-gke-grafana/{backend,versions,providers,variables,main,outputs}.tf`, `.terraform.lock.hcl`, `terraform.tfvars.example`, `dashboards/cashight-gke.json`, `tests/dashboard.tftest.hcl`
- Modify: `.github/workflows/tf-ci.yaml`

**Interfaces:**
- Consumes: a Grafana data source of type `stackdriver` named exactly `Google Cloud Monitoring`, created by the owner in Task 4.
- Produces: `grafana_folder.gke` (title `Cashight GKE`), `grafana_dashboard.gke` (uid `cashight-gke`, title `Cashight GKE`), output `dashboard_url`; variables `grafana_url` and `grafana_auth` (sensitive).

- [ ] **Step 1: Write the failing tests**

Mock the `grafana` provider. With `d = jsondecode(grafana_dashboard.gke.config_json)`, assert:

```hcl
d.uid == "cashight-gke" && d.title == "Cashight GKE" && d.refresh == "5m"

one([for v in d.templating.list : v if v.type == "datasource"]).query == "stackdriver"
one([for v in d.templating.list : v if v.type == "datasource"]).regex == "/^Google Cloud Monitoring$/"

toset([for p in d.panels : p.title]) == toset([
  "API up (regions of 6)", "Pods running", "Restarts, 24 h", "5xx, 24 h",
  "CPU vs limit", "Memory vs limit", "Requests by status class",
  "Load balancer latency p95", "Node CPU and memory", "Pod network in and out",
])

# Every query is PromQL against this project and the dashboard's data source.
alltrue(flatten([for p in d.panels : [for t in p.targets :
  t.queryType == "promQL" && t.promQLQuery.projectName == "cashight" &&
  t.datasource.uid == "$${gcm}"]]))
```

Also assert that every `expr` containing `kubernetes_io:` contains `cluster_name="cashight-v2-gke"`, and that the first four panels' queries equal the table in Step 3.

- [ ] **Step 2: Run them and see them fail**

Run: `cd terraform/v2-gke-grafana && terraform init -backend=false && terraform test`
Expected: FAIL.

- [ ] **Step 3: Implement**

- Backend: same as `terraform/v2-gke/backend.tf`, with key `cashight/v2-gke-grafana/terraform.tfstate`.
- Load the JSON with `file()`, so Grafana's own `${gcm}` survives, and set `overwrite = true`.
- Lock providers for `darwin_arm64` and `linux_amd64` with `terraform providers lock`.
- Layout: a row of four stat panels, then three rows of two time series. Utilization panels use unit `percentunit`, latency `ms`, network `Bps`.
- Use fixed windows, not `$__rate_interval`. Below, `S` is `cluster_name="cashight-v2-gke",namespace_name="cashight"`.

| Panel | Query |
|---|---|
| API up (regions of 6) | `sum(monitoring_googleapis_com:uptime_check_check_passed{monitored_resource="uptime_url"})` |
| Pods running | `count(count by (pod_name) (kubernetes_io:container_uptime{S})) or vector(0)` |
| Restarts, 24 h | `sum(increase(kubernetes_io:container_restart_count{S}[1d]))` |
| 5xx, 24 h | `sum(increase(loadbalancing_googleapis_com:https_request_count{response_code_class="500"}[1d])) or vector(0)` |
| CPU vs limit | `max by (pod_name) (kubernetes_io:container_cpu_limit_utilization{S})` |
| Memory vs limit | `max by (pod_name) (kubernetes_io:container_memory_limit_utilization{S,memory_type="non-evictable"})` |
| Requests by status class | `sum by (response_code_class) (increase(loadbalancing_googleapis_com:https_request_count[5m]))` |
| Load balancer latency p95 | `histogram_quantile(0.95, sum by (le) (rate(loadbalancing_googleapis_com:https_total_latencies_bucket[5m])))` |
| Node CPU and memory | `kubernetes_io:node_cpu_allocatable_utilization{cluster_name="cashight-v2-gke"}`; `kubernetes_io:node_memory_allocatable_utilization{cluster_name="cashight-v2-gke",memory_type="non-evictable"}` |
| Pod network in and out | `sum by (pod_name) (rate(kubernetes_io:pod_network_received_bytes_count{S}[5m]))`; the same for `pod_network_sent_bytes_count` |

- `tf-ci.yaml`: add job `v2-gke-grafana`, a copy of job `grafana` with the new working directory.

- [ ] **Step 4: Run the checks**

Run: `terraform fmt -recursive && terraform validate && terraform test`, then `tflint --init && tflint` if installed.
Expected: all pass.

- [ ] **Step 5: Check every query against the live project**

Send each `expr` from the JSON to `https://monitoring.googleapis.com/v1/projects/cashight/location/global/prometheus/api/v1/query` with a `gcloud auth print-access-token` bearer token.
Expected: `status: success` and at least one result for each.

- [ ] **Step 6: Commit**

`feat(grafana): add the GKE dashboard root`

### Task 3: Runbook

**Files:**
- Modify: `docs/v2-gke.md`, `CLAUDE.md` (Commands table)

- [ ] **Step 1: Add section 16, "Monitoring", to `docs/v2-gke.md`**

Cover what runs where, first-time setup (Task 4's steps), the three alerts with first checks for each, key rotation, and the September 2027 alerting charge. Rotation order: create the new key, update the data source, **Save & test**, then delete the old key.

- [ ] **Step 2: Correct section 10**

Replace "The trade-off is that the GKE console's pod, workload and container metrics are gone." with a statement that the paid kube-state, kubelet and cAdvisor packages are gone, while the free `kubernetes.io/*` system metrics (CPU, memory, restarts, network) are still collected. Link section 16.

- [ ] **Step 3: Add a `CLAUDE.md` Commands row**

Task "Production (GKE): Grafana dashboard", command `terraform -chdir=terraform/v2-gke-grafana apply`, linked to section 16.

- [ ] **Step 4: Commit and open the PR**

`docs(v2-gke): add the monitoring runbook`. Push and open a PR into `main`. Expected: every check green, including the new job.

### Task 4: Go live (owner, after merge)

- [ ] **Step 1: Apply the Google side**

Run: `terraform -chdir=terraform/v2-gke plan`, then `bash scripts/v2-gke/apply.sh`, which applies without asking.
Expected in the plan: 5 creates (service account, role, three alert policies). One in-place cluster change on `enable_metrics` may also appear: Autopilot ignored that setting on 2026-12-11 and keeps it `true`. Anything else, stop.

- [ ] **Step 2: Prepare Grafana**

Confirm the old stack still opens, or create a free one in Singapore. Create a service account token with role Admin, and copy `terraform.tfvars.example` to `terraform.tfvars` with the URL and token.

- [ ] **Step 3: Create the key and data source**

```bash
KEY_DIR=$(mktemp -d)
gcloud iam service-accounts keys create "$KEY_DIR/key.json" --project cashight \
  --iam-account "$(terraform -chdir=terraform/v2-gke output -raw grafana_reader_email)"
```

In Grafana, add a Google Cloud Monitoring data source named `Google Cloud Monitoring`, choose **Google JWT File**, upload the file, then **Save & test**. Expected: success. Then run `rm -r "$KEY_DIR"`.

- [ ] **Step 4: Apply the dashboard**

Run: `terraform -chdir=terraform/v2-gke-grafana init`, then `apply`.
Expected: 2 creates. All 10 panels show data, with 0 in "5xx, 24 h". If panels fail although Step 5 of Task 2 passed, build one PromQL panel in the browser, compare its JSON, and fix the file through a PR.

- [ ] **Step 5: Test one alert email**

In the Google Cloud console, change `cashight-gcp-memory-high` to `> 0.05` with no retest window. When the email arrives, rerun `bash scripts/v2-gke/apply.sh` to restore it.
Expected: the plan shows only that policy changing back, plus the known drift.

- [ ] **Step 6: Confirm nothing drifts and nothing is billed**

A second plan of `terraform/v2-gke-grafana` shows no changes. After a week, Billing Reports show no new Cloud Monitoring charge; record both in section 16.
