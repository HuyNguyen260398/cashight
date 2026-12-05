# The API's public entry point: a global static IP for the Gateway and a
# Google-managed certificate for api.cashight-gcp.nghuy.link, served through
# a certificate map.

resource "google_compute_global_address" "api" {
  name = "cashight-v2-gke-api"

  depends_on = [google_project_service.this]
}

resource "google_certificate_manager_dns_authorization" "api" {
  name   = "cashight-v2-gke-api"
  domain = local.api_hostname

  depends_on = [google_project_service.this]
}

resource "google_certificate_manager_certificate" "api" {
  name = "cashight-v2-gke-api"

  managed {
    domains            = [local.api_hostname]
    dns_authorizations = [google_certificate_manager_dns_authorization.api.id]
  }
}

resource "google_certificate_manager_certificate_map" "api" {
  name = "cashight-v2-gke"

  depends_on = [google_project_service.this]
}

resource "google_certificate_manager_certificate_map_entry" "api" {
  name         = "cashight-v2-gke-api"
  map          = google_certificate_manager_certificate_map.api.name
  hostname     = local.api_hostname
  certificates = [google_certificate_manager_certificate.api.id]
}
