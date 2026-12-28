# The API's public entry point on this cluster: a global static IP for the
# Gateway and a Google-managed certificate, served through a certificate map.

resource "google_compute_global_address" "api" {
  name = local.api_name
}

# The approval belongs to terraform/gke, because it must outlive this cluster:
# the certificate of the next one uses it too.
resource "google_certificate_manager_certificate" "api" {
  name = local.api_name

  managed {
    domains            = [local.gke.api_hostname]
    dns_authorizations = [local.gke.api_dns_authorization_id]
  }
}

resource "google_certificate_manager_certificate_map" "api" {
  name = var.cluster_name
}

resource "google_certificate_manager_certificate_map_entry" "api" {
  name         = local.api_name
  map          = google_certificate_manager_certificate_map.api.name
  hostname     = local.gke.api_hostname
  certificates = [google_certificate_manager_certificate.api.id]
}

# TLS for the API: 1.2 or newer with forward-secret AEAD ciphers, like the web
# app's TLSv1.2_2021. The Gateway uses it through
# deploy/gke/base/gcpgatewaypolicy.yaml.
resource "google_compute_ssl_policy" "api" {
  name            = local.api_name
  profile         = "RESTRICTED"
  min_tls_version = "TLS_1_2"
}
