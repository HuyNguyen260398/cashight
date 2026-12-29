# Run with: terraform test (from terraform/monitoring/). The provider is
# mocked: no Grafana stack, credentials or state needed. Every run but the
# *_panels ones covers all the detail dashboards, so a new one needs only its
# own list of panels.

mock_provider "grafana" {}

variables {
  grafana_url                = "https://x.grafana.net"
  grafana_auth               = "x"
  cloudfront_distribution_id = "EXAMPLE123"
}

# Applied against the mock so the folder uid is known.
run "identity_and_refresh" {
  command = apply

  # Google bills Monitoring API reads above 1M time series a month.
  assert {
    condition = length(grafana_dashboard.detail) > 0 && alltrue([
      for name, d in grafana_dashboard.detail :
      jsondecode(d.config_json).uid == name &&
      jsondecode(d.config_json).refresh == "5m" &&
      d.folder == grafana_folder.gke.uid
    ])
    error_message = "each dashboard is named after its file, refreshes every 5 minutes and lives in the folder"
  }
}

run "linked" {
  command = plan

  assert {
    condition = alltrue([
      for d in concat(values(grafana_dashboard.detail), [grafana_dashboard.gke]) :
      contains(jsondecode(d.config_json).tags, "cashight") &&
      one([for l in jsondecode(d.config_json).links : l.tags if l.type == "dashboards"]) == ["cashight"]
    ])
    error_message = "every dashboard, the overview included, links to the others through the tag cashight"
  }
}

run "only_our_data_source" {
  command = plan

  assert {
    condition = alltrue([
      for d in values(grafana_dashboard.detail) :
      one([for v in jsondecode(d.config_json).templating.list : v if v.type == "datasource"]).name == "gcm" &&
      one([for v in jsondecode(d.config_json).templating.list : v if v.type == "datasource"]).regex == "/^Google Cloud Monitoring$/"
    ])
    error_message = "the gcm variable selects only the data source named Google Cloud Monitoring"
  }

  assert {
    condition = alltrue(flatten([
      for d in values(grafana_dashboard.detail) : [
        for p in jsondecode(d.config_json).panels : [
          for t in p.targets :
          t.queryType == "promQL" && t.promQLQuery.projectName == "cashight" &&
          t.datasource.uid == "$${gcm}" && p.datasource.uid == "$${gcm}"
        ]
      ]
    ]))
    error_message = "every query is PromQL on project cashight through the gcm variable"
  }
}

# Community dashboards use these; Google bills them per sample.
run "only_free_metrics" {
  command = plan

  assert {
    condition = alltrue(flatten([
      for d in concat(values(grafana_dashboard.detail), [grafana_dashboard.gke]) : [
        for p in jsondecode(d.config_json).panels : [
          for t in p.targets :
          length(regexall("prometheus_googleapis_com:|\\bkube_|\\bnode_[a-z_]+_(seconds|bytes)_total", t.promQLQuery.expr)) == 0 &&
          length(regexall("(kubernetes_io|loadbalancing_googleapis_com|monitoring_googleapis_com|logging_googleapis_com):", t.promQLQuery.expr)) > 0
        ]
      ]
    ]))
    error_message = "only Google's free system metrics"
  }
}

run "queries_stay_on_this_cluster" {
  command = plan

  # Counted, so a query that names two metrics limits both.
  assert {
    condition = alltrue(flatten([
      for d in values(grafana_dashboard.detail) : [
        for p in jsondecode(d.config_json).panels : [
          for t in p.targets :
          length(regexall("(kubernetes_io|log_entry_count)[:{]", t.promQLQuery.expr)) ==
          length(regexall("cluster_name=\"cashight-gke\"", t.promQLQuery.expr))
        ]
      ]
    ]))
    error_message = "every Kubernetes and log query is limited to this cluster"
  }

  assert {
    condition = alltrue(flatten([
      for d in values(grafana_dashboard.detail) : [
        for p in jsondecode(d.config_json).panels : [
          for t in p.targets :
          strcontains(t.promQLQuery.expr, "namespace_name=\"cashight\"")
          if length(regexall("kubernetes_io:(autoscaler_)?(container|pod)_|log_entry_count", t.promQLQuery.expr)) > 0
        ] if p.title != "CPU requested by namespace"
      ]
    ]))
    error_message = "every pod and log query is limited to the cashight namespace"
  }
}

# No errors means no series, which must read 0 and not "No data".
run "counts_fall_back_to_zero" {
  command = plan

  assert {
    condition = alltrue(flatten([
      for d in values(grafana_dashboard.detail) : [
        for p in jsondecode(d.config_json).panels :
        strcontains(p.targets[0].promQLQuery.expr, "or vector(0)")
        if contains(["Errors logged, 24 h", "5xx share, 1 h", "Nodes ready", "Node problems", "Failed node requests, 24 h"], p.title)
      ]
    ]))
    error_message = "a count with nothing to report shows 0"
  }
}

run "traffic_panels" {
  command = plan

  assert {
    condition = toset([for p in jsondecode(grafana_dashboard.detail["cashight-traffic"].config_json).panels : p.title]) == toset([
      "Uptime, 30 d", "Error budget left (99.5%)", "Certificate, days left", "Errors logged, 24 h",
      "Probe result by region", "Probe latency by region", "Requests by status code",
      "Latency p95: total and backend", "5xx share, 1 h", "Requests by country, 24 h",
    ])
    error_message = "the ten panels of the design"
  }
}

run "workload_panels" {
  command = plan

  assert {
    condition = toset([for p in jsondecode(grafana_dashboard.detail["cashight-workload"].config_json).panels : p.title]) == toset([
      "CPU request per pod", "CPU Google recommends", "Memory request per pod", "Memory Google recommends",
      "CPU used by pod", "Memory used by pod", "Time spent waiting for CPU", "Time spent waiting for memory",
      "Local disk used by pod",
    ])
    error_message = "the nine panels of the design"
  }

  # Old and new pods overlap during a release, so a sum would double.
  assert {
    condition = alltrue(flatten([
      for p in jsondecode(grafana_dashboard.detail["cashight-workload"].config_json).panels : [
        for t in p.targets : !strcontains(t.promQLQuery.expr, "sum(kubernetes_io:container_cpu_request_cores")
      ]
    ]))
    error_message = "the request per pod is a max, never a sum"
  }
}

run "cluster_panels" {
  command = plan

  assert {
    condition = toset([for p in jsondecode(grafana_dashboard.detail["cashight-cluster"].config_json).panels : p.title]) == toset([
      "Nodes ready", "Node problems", "Failed node requests, 24 h", "Kubernetes version",
      "Node CPU and memory", "Node disk used", "CPU requested by namespace",
      "Pods waiting for a node", "Failed node requests by reason", "DNS latency p95",
    ])
    error_message = "the ten panels of the design"
  }
}

# Google's *_pressure_* metrics are gauges from 0 to 1 despite their names, so
# a rate would show almost 0 for a pod that waits all the time.
run "waiting_is_already_a_share" {
  command = plan

  assert {
    condition = alltrue(flatten([
      for d in values(grafana_dashboard.detail) : [
        for p in jsondecode(d.config_json).panels : [
          for t in p.targets :
          !strcontains(t.promQLQuery.expr, "rate(")
          if strcontains(t.promQLQuery.expr, "_pressure_")
        ]
      ]
    ]))
    error_message = "a pressure metric is read as it is, without rate()"
  }
}

# The 30-day window can still hold a check of a retired address.
run "uptime_is_production_only" {
  command = plan

  assert {
    condition = alltrue(flatten([
      for d in values(grafana_dashboard.detail) : [
        for p in jsondecode(d.config_json).panels : [
          for t in p.targets :
          length(regexall("uptime_check_", t.promQLQuery.expr)) == length(regexall("host=\"api.cashight.nghuy.link\"", t.promQLQuery.expr))
          if strcontains(t.promQLQuery.expr, "uptime_check_")
        ]
      ]
    ]))
    error_message = "every uptime query is limited to the production address"
  }
}

# One-off pods run in the same namespace.
run "errors_are_the_apis" {
  command = plan

  assert {
    condition = alltrue(flatten([
      for d in values(grafana_dashboard.detail) : [
        for p in jsondecode(d.config_json).panels : [
          for t in p.targets :
          strcontains(t.promQLQuery.expr, "container_name=\"app\"")
          if strcontains(t.promQLQuery.expr, "log_entry_count")
        ]
      ]
    ]))
    error_message = "error logs count the API container only"
  }
}

# topk ranks again at every step, so without @ end() the panel gathers every
# country that was in the top 10 at any moment.
run "countries_are_ranked_once" {
  command = plan

  assert {
    condition = alltrue(flatten([
      for d in values(grafana_dashboard.detail) : [
        for p in jsondecode(d.config_json).panels : [
          for t in p.targets :
          strcontains(t.promQLQuery.expr, "@ end()")
          if strcontains(t.promQLQuery.expr, "topk(")
        ]
      ]
    ]))
    error_message = "requests by country are ranked once, at the end of the range"
  }
}

# Google's gke-system-balloon pods only hold capacity: 12 of its 13.4 cores.
run "no_placeholder_pods" {
  command = plan

  assert {
    condition = alltrue(flatten([
      for d in values(grafana_dashboard.detail) : [
        for p in jsondecode(d.config_json).panels : [
          for t in p.targets :
          strcontains(t.promQLQuery.expr, "pod_name!~\"gke-system-balloon.*\"")
          if strcontains(t.promQLQuery.expr, "sum by (namespace_name)")
        ]
      ]
    ]))
    error_message = "placeholder pods are left out of the comparison"
  }
}
