# Cloud Billing adds its own writer. Managing the full access list here
# would revoke that grant and stop delivery.
resource "google_bigquery_dataset" "billing_export" {
  dataset_id                 = "cashight_billing_export"
  location                   = "US"
  delete_contents_on_destroy = false

  lifecycle {
    prevent_destroy = true
  }
}
