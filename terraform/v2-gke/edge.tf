# The API's public entry point: a global static IP for the Gateway and the
# Google-managed certificate for local.api_hostname (main_domain.tf), served
# through a certificate map.

resource "google_compute_global_address" "api" {
  name = "cashight-v2-gke-api"

  depends_on = [google_project_service.this]
}

resource "google_certificate_manager_certificate_map" "api" {
  name = "cashight-v2-gke"

  depends_on = [google_project_service.this]
}

resource "google_certificate_manager_certificate_map_entry" "api" {
  name         = "cashight-v2-gke-api"
  map          = google_certificate_manager_certificate_map.api.name
  hostname     = local.api_hostname
  certificates = [google_certificate_manager_certificate.api_main.id]
}
