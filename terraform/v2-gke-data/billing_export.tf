# Cloud Billing adds its own writer. Managing the full access list here
# would revoke that grant and stop delivery.
resource "google_bigquery_dataset" "billing_export" {
  #checkov:skip=CKV_GCP_81:Use Google-managed encryption for this export to avoid a separate KMS key and key access grants. See docs/v2-gke.md section 15.
  dataset_id                 = "cashight_billing_export"
  location                   = "US"
  delete_contents_on_destroy = false

  lifecycle {
    prevent_destroy = true
  }
}
