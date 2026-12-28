# Grafana Cloud reads this project's free Google metrics as this account
# (docs/v2-gke.md §16). The owner makes its key by hand and pastes it into the
# Grafana data source. There is deliberately no google_service_account_key
# here: Terraform would store the private key in its state.
resource "google_service_account" "grafana_reader" {
  account_id   = "cashight-grafana-reader"
  display_name = "Grafana Cloud metrics reader"

  depends_on = [google_project_service.this]
}

# Metrics only. Non-authoritative: the project is shared.
resource "google_project_iam_member" "grafana_reader" {
  project = var.project_id
  role    = "roles/monitoring.viewer"
  member  = "serviceAccount:${google_service_account.grafana_reader.email}"
}
