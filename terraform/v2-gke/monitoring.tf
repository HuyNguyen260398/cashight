# Probes the API from Google's checker regions once the hostname resolves
# (dns_live). No alert policy or notification channel: nothing is notified on
# failure until one is added (spec §12 question 3).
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

  depends_on = [google_project_service.this]
}
