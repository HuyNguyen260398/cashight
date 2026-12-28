locals {
  api_billing_principal = "principal://iam.googleapis.com/projects/${data.google_project.this.number}/locations/global/workloadIdentityPools/${var.project_id}.svc.id.goog/subject/ns/cashight/sa/cashight-api"
}

# Per project, not per cluster: every cluster in the project shares this
# workload identity pool, so the grants outlive any one of them.

# The dataset IAM resource rejects principal:// members in provider 8.12.
# The access resource passes iamMember through and preserves the export writer.
resource "google_bigquery_dataset_access" "api_billing_read" {
  project    = var.project_id
  dataset_id = local.data.billing_export_dataset_id
  role       = "READER" # BigQuery's dataset alias for roles/bigquery.dataViewer.
  iam_member = local.api_billing_principal

  depends_on = [google_project_service.this["bigquery.googleapis.com"]]
}

resource "google_project_iam_member" "api_bigquery_jobs" {
  project = var.project_id
  role    = "roles/bigquery.jobUser"
  member  = local.api_billing_principal

  depends_on = [google_project_service.this["bigquery.googleapis.com"]]
}
