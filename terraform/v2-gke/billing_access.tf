locals {
  api_billing_principal = "principal://iam.googleapis.com/projects/${data.google_project.this.number}/locations/global/workloadIdentityPools/${var.project_id}.svc.id.goog/subject/ns/cashight/sa/cashight-api"
}

# Additive grants preserve the export writer and other project members.
resource "google_bigquery_dataset_iam_member" "api_billing_read" {
  project    = var.project_id
  dataset_id = local.data.billing_export_dataset_id
  role       = "roles/bigquery.dataViewer"
  member     = local.api_billing_principal

  depends_on = [google_container_cluster.this, google_project_service.this["bigquery.googleapis.com"]]
}

resource "google_project_iam_member" "api_bigquery_jobs" {
  project = var.project_id
  role    = "roles/bigquery.jobUser"
  member  = local.api_billing_principal

  depends_on = [google_container_cluster.this, google_project_service.this["bigquery.googleapis.com"]]
}
