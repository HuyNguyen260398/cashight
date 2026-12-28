# Probes the API from Google's checker regions once the hostname resolves
# (dns_live), and emails alert_email when it fails (spec §12 question 3,
# decided 2026-12-07).
resource "google_monitoring_uptime_check_config" "api" {
  count = var.dns_live ? 1 : 0

  display_name = "cashight-gcp-api-health"
  period       = "60s"
  timeout      = "10s"

  monitored_resource {
    type = "uptime_url"
    labels = {
      host       = local.api_hostname
      project_id = var.project_id
    }
  }

  http_check {
    path         = "/health"
    port         = 443
    use_ssl      = true
    validate_ssl = true
  }

  # A new host replaces the check, and Google refuses to delete a check an
  # alert policy still uses: create the new one, move api_down onto it, then
  # delete the old one.
  lifecycle {
    create_before_destroy = true
  }

  depends_on = [google_project_service.this]
}

locals {
  api_down_alert = var.dns_live && var.alert_email != ""
}

resource "google_monitoring_notification_channel" "email" {
  count = local.api_down_alert ? 1 : 0

  display_name = "cashight-gcp API alerts"
  type         = "email"
  labels = {
    email_address = var.alert_email
  }

  depends_on = [google_project_service.this]
}

# The console's default uptime alert: each checker region reports pass/fail
# every 60 s; the condition counts the regions whose latest result (within 20
# minutes) is a failure, and fires when more than one fails for a minute, so a
# single region's network blip does not send an email. No cost: alerting is
# not billed before September 2027, and policies on uptime metrics are exempt
# from the announced alerting charges (Google Cloud Observability pricing,
# checked 2026-12-07).
resource "google_monitoring_alert_policy" "api_down" {
  count = local.api_down_alert ? 1 : 0

  display_name = "cashight-gcp-api-down"
  combiner     = "OR"
  enabled      = true

  conditions {
    display_name = "GET https://${local.api_hostname}/health fails from more than one region"

    condition_threshold {
      filter = join(" AND ", [
        "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\"",
        "resource.type=\"uptime_url\"",
        "metric.label.check_id=\"${google_monitoring_uptime_check_config.api[0].uptime_check_id}\"",
      ])
      comparison      = "COMPARISON_GT"
      threshold_value = 1
      duration        = "60s"

      aggregations {
        alignment_period     = "1200s"
        per_series_aligner   = "ALIGN_NEXT_OLDER"
        cross_series_reducer = "REDUCE_COUNT_FALSE"
        group_by_fields      = ["resource.label.project_id", "resource.label.host"]
      }

      trigger {
        count = 1
      }
    }
  }

  alert_strategy {
    auto_close = "1800s"
  }

  documentation {
    mime_type = "text/markdown"
    content   = "The API at https://${local.api_hostname}/health is failing from more than one Cloud Monitoring checker region. Runbook: docs/gke.md, sections 8 (logs) and 5 (rollback). Start with `kubectl get pods -n cashight` and the load balancer log (`resource.type=\"http_load_balancer\"`, `jsonPayload.statusDetails`)."
  }

  notification_channels = [google_monitoring_notification_channel.email[0].id]
}


# Early warnings, on the same email channel as api_down (docs/gke.md §16).
# They read metrics Google already collects for free. In Google rather than in
# Grafana, so they still work if Grafana or its key does not. Counts are
# written "> 2.5" because increase() extrapolates and can return a fraction
# just under 3.
locals {
  # One cluster, or several while a migration is under way.
  gke_cluster_match = length(var.monitored_clusters) == 1 ? "=\"${var.monitored_clusters[0]}\"" : "=~\"${join("|", sort(var.monitored_clusters))}\""
  gke_pods          = "cluster_name${local.gke_cluster_match},namespace_name=\"cashight\""

  gke_alerts = {
    "pod-restarting" = {
      condition = "A cashight pod restarted 3 or more times in 15 minutes"
      query     = "max by (pod_name) (increase(kubernetes_io:container_restart_count{${local.gke_pods}}[15m])) > 2.5"
      duration  = "0s"
      first     = "Run `kubectl -n cashight describe pod <pod>` for the last state and exit code, then `kubectl -n cashight logs <pod> --previous`."
    }
    "memory-high" = {
      condition = "A cashight pod is above 85% of its memory limit for 10 minutes"
      query     = "max by (pod_name) (kubernetes_io:container_memory_limit_utilization{${local.gke_pods},memory_type=\"non-evictable\"}) > 0.85"
      duration  = "600s"
      first     = "Run `kubectl -n cashight top pods`. The limit is in deploy/gke/base/deployment.yaml; a pod that reaches it is killed and restarted."
    }
    # A count, not a ratio: the uptime probes would dilute a ratio. Google
    # samples this metric, and a small burst reads as 0 or 8 (measured on 4xx,
    # 2026-12-26): one error may alert and a few may be missed. A sustained
    # failure always shows.
    "api-5xx" = {
      condition = "The load balancer answered about 3 or more 5xx in 10 minutes (sampled)"
      query     = "sum(increase(loadbalancing_googleapis_com:https_request_count{response_code_class=\"500\"}[10m])) > 2.5"
      duration  = "0s"
      first     = "Read the load balancer log (`resource.type=\"http_load_balancer\"`, `jsonPayload.statusDetails`), then the API pods' logs."
    }
  }
}

resource "google_monitoring_alert_policy" "gke" {
  for_each = local.api_down_alert ? local.gke_alerts : {}

  display_name = "cashight-gcp-${each.key}"
  combiner     = "OR"
  enabled      = true

  conditions {
    display_name = each.value.condition

    condition_prometheus_query_language {
      query               = each.value.query
      duration            = each.value.duration
      evaluation_interval = "60s"
    }
  }

  alert_strategy {
    auto_close = "1800s"
  }

  documentation {
    mime_type = "text/markdown"
    content   = "${each.value.condition}. ${each.value.first} Runbook: docs/gke.md, section 16."
  }

  notification_channels = [google_monitoring_notification_channel.email[0].id]
}
