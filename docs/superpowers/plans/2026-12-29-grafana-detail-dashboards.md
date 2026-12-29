# Grafana Detail Dashboards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add three Grafana dashboards (API traffic, workload, cluster) beside "Cashight GKE", from free Google metrics.

**Architecture:** Each dashboard is a JSON file in `terraform/monitoring/dashboards/`, published by one `grafana_dashboard.detail` resource with `for_each`. The existing `grafana_dashboard.gke` and its address stay as they are. Links between dashboards use the shared tag `cashight`.

**Queries:** All were run against the live project on 2026-12-29 and returned data. The final review corrected six of the choices below; the tables hold the corrected queries.

**Tech Stack:** Terraform 1.11+, provider `grafana/grafana` 4.47, PromQL on Google Cloud Monitoring.

**Spec:** [`docs/superpowers/specs/2026-12-29-grafana-detail-dashboards-design.md`](../specs/2026-12-29-grafana-detail-dashboards-design.md)

## Global Constraints

- Metrics may start only with `kubernetes_io:`, `loadbalancing_googleapis_com:`, `monitoring_googleapis_com:` or `logging_googleapis_com:`. Never `prometheus_googleapis_com:`, `kube_` or `node_`: those are billed.
- Every `kubernetes_io:` selector carries `cluster_name="cashight-gke"`; every container, pod and log selector also carries `namespace_name="cashight"`, except the one panel that compares namespaces.
- `refresh` is `5m`, `time` is the last 6 hours, `timezone` is `browser`, `schemaVersion` is 39.
- Copy the panel shape (data source `${gcm}`, `queryType` `promQL`, `projectName` `cashight`, `step` `$__interval`) and the `templating` block from `dashboards/cashight-gke.json`.
- CI never applies `terraform/monitoring`. The owner applies it after the merge.
- The repository is public: no token, Grafana URL or email address in a tracked file.

## Review Focus

- A quiet period has no 5xx or error-log series: those panels read 0, not "No data" (Tasks 1 and 3, test `counts_fall_back_to_zero`).
- A release replaces pods, so old and new pod names overlap: per-pod panels show both, and single figures use `max`, never a sum across releases (Task 2).
- During a cluster migration a second cluster exists: every Kubernetes query stays on `cashight-gke` (test `queries_stay_on_this_cluster`).
- A dashboard left open all month: refresh is not faster than 5 minutes (test `identity_and_refresh`).
- Someone adds a panel from a community dashboard: a billed metric fails the test (test `only_free_metrics`).

---

### Task 1: The API traffic dashboard and the shared wiring

**Files:**
- Create: `terraform/monitoring/dashboards/cashight-traffic.json`
- Create: `terraform/monitoring/tests/detail_dashboards.tftest.hcl`
- Modify: `terraform/monitoring/main.tf`, `terraform/monitoring/outputs.tf`
- Modify: `terraform/monitoring/dashboards/cashight-gke.json` (add the link; it already has the tag)

**Interfaces:**
- Produces: `local.detail_dashboards`, a `toset` of file names without `.json`; `grafana_dashboard.detail[<name>]`; output `detail_dashboard_urls`, a map of name to URL. Each dashboard's `uid` equals its file name.

- [ ] **Step 1: Write the failing tests** in `detail_dashboards.tftest.hcl`, with the mock provider and variables of `dashboard.tftest.hcl`. Each run iterates over `grafana_dashboard.detail`, so later dashboards are covered without new assertions:
  - `identity_and_refresh`: `uid == each key`, `refresh == "5m"`, tags contain `cashight`, folder is `grafana_folder.gke.uid` (`command = apply`).
  - `only_our_data_source`: the same assertions as `dashboard_uses_only_our_data_source`, for every target of every panel.
  - `only_free_metrics`: `length(regexall("prometheus_googleapis_com:|\\bkube_|\\bnode_[a-z]+_(seconds|bytes)_total", expr)) == 0`.
  - `queries_stay_on_this_cluster`: each `expr` containing `kubernetes_io:` contains `cluster_name="cashight-gke"`.
  - `counts_fall_back_to_zero`: the exprs of the panels titled `Errors logged, 24 h`, `5xx share, 1 h` and `Node problems` contain `or vector(0)` (skip titles a dashboard does not have).
  - `traffic_panels`: the set of titles of `cashight-traffic` equals the ten in Step 4.
  - `linked`: all four dashboards, including `grafana_dashboard.gke`, have tag `cashight` and one link with `type == "dashboards"` and `tags == ["cashight"]`.

- [ ] **Step 2: Run them.** `terraform -chdir=terraform/monitoring init -backend=false && terraform -chdir=terraform/monitoring test`. Expected: FAIL, `grafana_dashboard.detail` is not declared.

- [ ] **Step 3: Wire it.** Add `local.detail_dashboards = toset(["cashight-traffic"])`, the `grafana_dashboard.detail` resource (`file()`, same folder, `overwrite = true`) and the output. Every dashboard JSON has the tag `cashight` and this link:

```json
"links": [{ "type": "dashboards", "title": "Cashight", "tags": ["cashight"], "asDropdown": false, "includeVars": false, "keepTime": true, "targetBlank": false }]
```

- [ ] **Step 4: Create `cashight-traffic.json`**, title "Cashight API traffic". Stats are 6 wide and 4 high in the first row; the rest are 12 wide and 8 high. Panels that look back 30 days set `interval` to `5m`.

| Panel | Type, unit | Query |
|---|---|---|
| Uptime, 30 d | stat, percentunit, 2 decimals; red, yellow from 0.995, green from 0.998 | `avg(avg_over_time(monitoring_googleapis_com:uptime_check_check_passed{monitored_resource="uptime_url",host="api.cashight.nghuy.link"}[30d]))` |
| Error budget left (99.5%) | stat, percentunit; red, yellow from 0.25, green from 0.5 | `1 - (1 - avg(avg_over_time(monitoring_googleapis_com:uptime_check_check_passed{monitored_resource="uptime_url",host="api.cashight.nghuy.link"}[30d]))) / 0.005` |
| Certificate, days left | stat, 0 decimals; red, yellow from 7, green from 21 | `min(monitoring_googleapis_com:uptime_check_time_until_ssl_cert_expires{monitored_resource="uptime_url",host="api.cashight.nghuy.link"})` |
| Errors logged, 24 h | stat, 0 decimals; green, yellow from 1, red from 10 | `sum(increase(logging_googleapis_com:log_entry_count{monitored_resource="k8s_container",cluster_name="cashight-gke",namespace_name="cashight",container_name="app",severity=~"ERROR\|CRITICAL\|ALERT\|EMERGENCY"}[1d])) or vector(0)` |
| Probe result by region | timeseries, 0 to 1 | `avg by (checker_location) (monitoring_googleapis_com:uptime_check_check_passed{monitored_resource="uptime_url",host="api.cashight.nghuy.link"})` |
| Probe latency by region | timeseries, ms | `avg by (checker_location) (monitoring_googleapis_com:uptime_check_request_latency{monitored_resource="uptime_url",host="api.cashight.nghuy.link"})` |
| Requests by status code | timeseries, short, stacked | `sum by (response_code) (increase(loadbalancing_googleapis_com:https_request_count[5m]))` |
| Latency p95: total and backend | timeseries, ms, target A "total" | `histogram_quantile(0.95, sum by (le) (rate(loadbalancing_googleapis_com:https_total_latencies_bucket[5m])))` |
| (same panel) | target B "backend" | `histogram_quantile(0.95, sum by (le) (rate(loadbalancing_googleapis_com:https_backend_latencies_bucket[5m])))` |
| 5xx share, 1 h | timeseries, percentunit, min 0 | `(sum(increase(loadbalancing_googleapis_com:https_request_count{response_code_class="500"}[1h])) or vector(0)) / sum(increase(loadbalancing_googleapis_com:https_request_count[1h]))` |
| Requests by country, 24 h | bargauge, short | `topk(10, sum by (client_country) (increase(loadbalancing_googleapis_com:https_request_count[1d] @ end())))` |

- [ ] **Step 5: Run the tests** as in Step 2, plus `terraform -chdir=terraform/monitoring fmt -check -recursive`. Expected: PASS, including the existing `dashboard.tftest.hcl`.

- [ ] **Step 6: Commit** `feat(monitoring): add the API traffic dashboard`.

### Task 2: The workload dashboard

**Files:**
- Create: `terraform/monitoring/dashboards/cashight-workload.json`
- Modify: `terraform/monitoring/main.tf` (add the name to `local.detail_dashboards`), `terraform/monitoring/tests/detail_dashboards.tftest.hcl`

**Interfaces:**
- Consumes: `local.detail_dashboards` and the shared runs from Task 1.

- [ ] **Step 1: Write the failing test** `workload_panels`: the titles of `cashight-workload` equal the nine below, and no `expr` in it contains `sum(kubernetes_io:container_cpu_request_cores`.

- [ ] **Step 2: Run it.** Expected: FAIL, no `cashight-workload` key.

- [ ] **Step 3: Create the JSON**, title "Cashight workload", and add its name to the local. Layout as in Task 1. In the two "used" panels, show the request and the recommendation as dashed lines.

| Panel | Type, unit | Query |
|---|---|---|
| CPU request per pod | stat, cores, 3 decimals | `max(kubernetes_io:container_cpu_request_cores{cluster_name="cashight-gke",namespace_name="cashight"})` |
| CPU Google recommends | stat, cores, 3 decimals | `max(kubernetes_io:autoscaler_container_cpu_per_replica_recommended_request_cores{cluster_name="cashight-gke",namespace_name="cashight"})` |
| Memory request per pod | stat, bytes | `max(kubernetes_io:container_memory_request_bytes{cluster_name="cashight-gke",namespace_name="cashight"})` |
| Memory Google recommends | stat, bytes | `max(kubernetes_io:autoscaler_container_memory_per_replica_recommended_request_bytes{cluster_name="cashight-gke",namespace_name="cashight"})` |
| CPU used by pod | timeseries, cores, log scale base 10; targets B and C are the first two stats' queries | `sum by (pod_name) (rate(kubernetes_io:container_cpu_core_usage_time{cluster_name="cashight-gke",namespace_name="cashight"}[5m]))` |
| Memory used by pod | timeseries, bytes; targets B and C are the memory stats' queries | `sum by (pod_name) (kubernetes_io:container_memory_used_bytes{cluster_name="cashight-gke",namespace_name="cashight",memory_type="non-evictable"})` |
| Time spent waiting for CPU | timeseries, percentunit | `max by (pod_name) (kubernetes_io:pod_cpu_pressure_some_total_stall_time_seconds{cluster_name="cashight-gke",namespace_name="cashight"})` |
| Time spent waiting for memory | timeseries, percentunit | `max by (pod_name) (kubernetes_io:pod_memory_pressure_some_total_stall_time_seconds{cluster_name="cashight-gke",namespace_name="cashight"})` |
| Local disk used by pod | timeseries, bytes | `max by (pod_name) (kubernetes_io:pod_ephemeral_storage_used_bytes{cluster_name="cashight-gke",namespace_name="cashight"})` |

- [ ] **Step 4: Run the tests and `fmt -check`.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(monitoring): add the workload dashboard`.

### Task 3: The cluster dashboard

**Files:**
- Create: `terraform/monitoring/dashboards/cashight-cluster.json`
- Modify: `terraform/monitoring/main.tf`, `terraform/monitoring/tests/detail_dashboards.tftest.hcl`

**Interfaces:**
- Consumes: `local.detail_dashboards` and the shared runs from Task 1.

- [ ] **Step 1: Write the failing test** `cluster_panels`: the titles of `cashight-cluster` equal the ten below.

- [ ] **Step 2: Run it.** Expected: FAIL, no `cashight-cluster` key.

- [ ] **Step 3: Create the JSON**, title "Cashight cluster", and add its name to the local. Layout as in Task 1. "Kubernetes version" shows the label: `displayName` `${__field.labels.cluster_version}`, `textMode` `name`.

| Panel | Type, unit | Query |
|---|---|---|
| Nodes ready | stat; red, green from 2 | `sum(kubernetes_io:node_status_condition{cluster_name="cashight-gke",condition="Ready",status="True"}) or vector(0)` |
| Node problems | stat; green, red from 1 | `sum(kubernetes_io:node_status_condition{cluster_name="cashight-gke",condition=~"MemoryPressure\|DiskPressure\|PIDPressure\|NetworkUnavailable",status="True"}) or vector(0)` |
| Failed node requests, 24 h | stat; green, yellow from 1 | `sum(increase(kubernetes_io:autoscaler_cluster_node_provisioning_failed_attempts_count_per_ccc{cluster_name="cashight-gke"}[1d])) or vector(0)` |
| Kubernetes version | stat | `kubernetes_io:cluster_version{cluster_name="cashight-gke"}` |
| Node CPU and memory | timeseries, percentunit; target A | `max by (node_name) (kubernetes_io:node_cpu_allocatable_utilization{cluster_name="cashight-gke"})` |
| (same panel) | target B | `max by (node_name) (kubernetes_io:node_memory_allocatable_utilization{cluster_name="cashight-gke",memory_type="non-evictable"})` |
| Node disk used | timeseries, percentunit | `max by (node_name) (kubernetes_io:node_ephemeral_storage_used_bytes{cluster_name="cashight-gke"} / kubernetes_io:node_ephemeral_storage_total_bytes{cluster_name="cashight-gke"})` |
| CPU requested by namespace | timeseries, cores, stacked | `sum by (namespace_name) (kubernetes_io:container_cpu_request_cores{cluster_name="cashight-gke",pod_name!~"gke-system-balloon.*"})` |
| Pods waiting for a node | timeseries, short | `max by (reason) (kubernetes_io:autoscaler_cluster_pending_pods_per_ccc{cluster_name="cashight-gke"})` |
| Failed node requests by reason | timeseries, short | `sum by (reason) (increase(kubernetes_io:autoscaler_cluster_node_provisioning_failed_attempts_count_per_ccc{cluster_name="cashight-gke"}[1h]))` |
| DNS latency p95 | timeseries, s | `histogram_quantile(0.95, sum by (le) (rate(kubernetes_io:networking_dns_node_local_dns_dns_request_latencies_bucket{cluster_name="cashight-gke"}[5m])))` |

- [ ] **Step 4: Run the tests and `fmt -check`.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(monitoring): add the cluster dashboard`.

### Task 4: Documentation

**Files:**
- Modify: `docs/gke.md` §16, `docs/diagrams/production/monitoring-access.html` and `monitoring-access-dark.html`, and their two PNGs

- [ ] **Step 1: Update §16.** The table lists the four dashboards, one line each on what question it answers. "First-time setup" step 5 expects five creates on a new stack. Add that a cluster rename means changing `cluster_name` in all four files.
- [ ] **Step 2: Update the picture.** Change "10 panels · read-only key" to "4 dashboards · read-only key" and "Dashboard" to "Dashboards" in both HTML files, then export both PNGs again at scale 2 with the diagram-design skill's `export_png.py`.
- [ ] **Step 3: Check.** `grep -rn "10 panels" docs/diagrams/production` prints nothing.
- [ ] **Step 4: Commit** `docs: describe the four Grafana dashboards`, then open a PR into `main`.

### Task 5: Apply and verify (owner, after the merge)

- [ ] **Step 1:** `terraform -chdir=terraform/monitoring plan`. Expected: 3 to add, 1 to change (the overview's link), 0 to destroy. Stop on anything else.
- [ ] **Step 2:** `terraform -chdir=terraform/monitoring apply`, then `plan` again. Expected: no changes.
- [ ] **Step 3:** Open each dashboard. Every panel shows data or 0, and the links at the top reach the other three.
- [ ] **Step 4:** After a week, run `sum(increase(monitoring_googleapis_com:billing_time_series_billed_for_queries_count[7d]))` in Grafana Explore. Expected: well under 250,000.
