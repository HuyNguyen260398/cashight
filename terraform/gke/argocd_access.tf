# What Argo CD's public name needs and a cluster must not take with it
# (docs/superpowers/specs/2026-12-30-argocd-domain-design.md). Google's
# Identity-Aware Proxy (IAP) stands in front: it asks for a Google sign-in and
# lets in only the account below. The entry point itself is in
# terraform/cluster/argocd_access.tf.

locals {
  argocd_hostname = "argocd.cashight.nghuy.link"

  # The sign-in client (Cloud console, "Clients"), made by hand: Google has no
  # API for it in a project without an organization. Not secret: it is in the
  # address of Google's sign-in page.
  argocd_iap_client_id = "407242879910-v68pjb3fo7h758dsejiukjc8t3k9vtfi.apps.googleusercontent.com"
}

# ── Certificate approval, like the API's (main_domain.tf) ────────────────────

resource "google_certificate_manager_dns_authorization" "argocd" {
  name   = "cashight-gke-argocd"
  domain = local.argocd_hostname
  type   = "PER_PROJECT_RECORD"

  depends_on = [google_project_service.this]
}

resource "aws_route53_record" "argocd_authorization" {
  zone_id = data.aws_route53_zone.nghuy_link.zone_id
  name    = google_certificate_manager_dns_authorization.argocd.dns_resource_record[0].name
  type    = google_certificate_manager_dns_authorization.argocd.dns_resource_record[0].type
  ttl     = 300
  records = [google_certificate_manager_dns_authorization.argocd.dns_resource_record[0].data]
}

# ── Who gets in ──────────────────────────────────────────────────────────────

# For every IAP-protected page of the project; Argo CD is the only one.
resource "google_iap_web_iam_member" "argocd" {
  count = nonsensitive(var.argocd_user_email != "") ? 1 : 0

  project = var.project_id
  role    = "roles/iap.httpsResourceAccessor"
  member  = "user:${var.argocd_user_email}"

  depends_on = [google_project_service.this]
}

# The client's secret. Terraform makes only the empty place, so the value is
# never in its state; the owner adds it (docs/gke.md §9).
resource "google_secret_manager_secret" "argocd_iap_client" {
  secret_id = "cashight-argocd-iap-client"
  labels    = local.labels

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  depends_on = [google_project_service.this]
}

# ── The name ─────────────────────────────────────────────────────────────────

# By name, like the API's address (dns.tf).
data "google_compute_global_address" "live_argocd" {
  count = var.argocd_dns_live ? 1 : 0

  name = "${var.live_cluster}-argocd"
}

resource "aws_route53_record" "argocd" {
  #checkov:skip=CKV2_AWS_23:The target is the live cluster's Google static IP, not an AWS resource; the scripts that delete a cluster refuse the live one, so the record never outlives the address.
  count = var.argocd_dns_live ? 1 : 0

  zone_id = data.aws_route53_zone.nghuy_link.zone_id
  name    = local.argocd_hostname
  type    = "A"
  ttl     = 60
  records = [data.google_compute_global_address.live_argocd[0].address]
}
