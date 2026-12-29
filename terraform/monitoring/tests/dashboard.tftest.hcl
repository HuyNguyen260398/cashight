# Run with: terraform test (from terraform/monitoring/). The provider is
# mocked: no Grafana stack, credentials or state needed.

mock_provider "grafana" {}

variables {
  grafana_url                = "https://x.grafana.net"
  grafana_auth               = "x"
  cloudfront_distribution_id = "EXAMPLE123"
}

# Applied against the mock so the folder uid is known.
run "dashboard_in_folder" {
  command = apply

  assert {
    condition     = grafana_folder.gke.title == "Cashight GKE" && grafana_dashboard.gke.folder == grafana_folder.gke.uid
    error_message = "the dashboard lives in the folder Cashight GKE"
  }
}

run "dashboard_identity_and_refresh" {
  command = plan

  assert {
    condition = (
      jsondecode(grafana_dashboard.gke.config_json).uid == "cashight-gke" &&
      jsondecode(grafana_dashboard.gke.config_json).title == "Cashight GKE"
    )
    error_message = "titled Cashight GKE with uid cashight-gke"
  }

  # Google bills Monitoring API reads above 1M time series a month.
  assert {
    condition     = jsondecode(grafana_dashboard.gke.config_json).refresh == "5m"
    error_message = "a dashboard left open refreshes every 5 minutes, not faster"
  }
}

run "dashboard_uses_only_our_data_source" {
  command = plan

  assert {
    condition = (
      one([for v in jsondecode(grafana_dashboard.gke.config_json).templating.list : v if v.type == "datasource"]).name == "gcm" &&
      one([for v in jsondecode(grafana_dashboard.gke.config_json).templating.list : v if v.type == "datasource"]).query == "stackdriver" &&
      one([for v in jsondecode(grafana_dashboard.gke.config_json).templating.list : v if v.type == "datasource"]).regex == "/^Google Cloud Monitoring$/"
    )
    error_message = "the gcm variable selects only the data source named Google Cloud Monitoring"
  }

  assert {
    condition = alltrue(flatten([
      for p in jsondecode(grafana_dashboard.gke.config_json).panels : [
        for t in p.targets :
        t.queryType == "promQL" && t.promQLQuery.projectName == "cashight" &&
        t.datasource.uid == "$${gcm}" && p.datasource.uid == "$${gcm}"
      ]
    ]))
    error_message = "every query is PromQL on project cashight through the gcm variable"
  }
}

run "dashboard_panels" {
  command = plan

  assert {
    condition = toset([for p in jsondecode(grafana_dashboard.gke.config_json).panels : p.title]) == toset([
      "API up (regions of 6)", "Pods running", "Restarts, 24 h", "5xx, 24 h",
      "CPU vs limit", "Memory vs limit", "Requests by status class",
      "Load balancer latency p95", "Node CPU and memory", "Pod network in and out",
    ])
    error_message = "the ten panels of the design"
  }

  assert {
    condition = {
      for p in jsondecode(grafana_dashboard.gke.config_json).panels : p.title => p.targets[0].promQLQuery.expr
      if p.type == "stat"
      } == {
      "API up (regions of 6)" = "sum(monitoring_googleapis_com:uptime_check_check_passed{monitored_resource=\"uptime_url\"})"
      # No pods means no series: without the 0 the tile keeps its last value.
      "Pods running" = "count(count by (pod_name) (kubernetes_io:container_uptime{cluster_name=\"cashight-gke\",namespace_name=\"cashight\"})) or vector(0)"
      # One total: pods replaced by a release keep reporting for a day.
      "Restarts, 24 h" = "sum(increase(kubernetes_io:container_restart_count{cluster_name=\"cashight-gke\",namespace_name=\"cashight\"}[1d]))"
      # No 5xx means no series, which must read 0 and not "No data".
      "5xx, 24 h" = "sum(increase(loadbalancing_googleapis_com:https_request_count{response_code_class=\"500\"}[1d])) or vector(0)"
    }
    error_message = "the four figures use the design's queries"
  }

  assert {
    condition = alltrue(flatten([
      for p in jsondecode(grafana_dashboard.gke.config_json).panels : [
        for t in p.targets :
        strcontains(t.promQLQuery.expr, "cluster_name=\"cashight-gke\"")
        if strcontains(t.promQLQuery.expr, "kubernetes_io:")
      ]
    ]))
    error_message = "every Kubernetes query is limited to this cluster"
  }

  assert {
    condition = alltrue(flatten([
      for p in jsondecode(grafana_dashboard.gke.config_json).panels : [
        for t in p.targets :
        strcontains(t.promQLQuery.expr, "namespace_name=\"cashight\"")
        if strcontains(t.promQLQuery.expr, "kubernetes_io:container_") || strcontains(t.promQLQuery.expr, "kubernetes_io:pod_")
      ]
    ]))
    error_message = "every pod query is limited to the cashight namespace"
  }
}
