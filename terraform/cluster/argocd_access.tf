# Argo CD's entry point on this cluster: https://argocd.cashight.nghuy.link,
# behind Google sign-in (docs/superpowers/specs/2026-12-30-argocd-domain-design.md).
# A Gateway of its own, so nothing here can touch the API's. The name, the
# account that gets in and the sign-in client are in terraform/gke.
#
# The address and the certificate are always there; argocd_public opens and
# closes the entry point. To close it, set it to false, then:
#   apply-cluster.sh <name> --allow-destroy 'helm_release.argocd_access[0]'
# The sign-in policy and its secret stay, so the sign-in works to the last.

locals {
  # terraform/gke finds the live cluster's address by this name.
  argocd_name = "${var.cluster_name}-argocd"

  # Add 1 after storing a new client secret, or the cluster keeps the old one.
  argocd_iap_secret_revision = 1

  # The owner stores the secret, then the client's ID is committed.
  argocd_has_client = local.gke.argocd_iap_client_id != ""
}

resource "google_compute_global_address" "argocd" {
  name = local.argocd_name
}

resource "google_certificate_manager_certificate" "argocd" {
  name = local.argocd_name

  managed {
    domains            = [local.gke.argocd_hostname]
    dns_authorizations = [local.gke.argocd_dns_authorization_id]
  }
}

resource "google_certificate_manager_certificate_map" "argocd" {
  name = local.argocd_name
}

resource "google_certificate_manager_certificate_map_entry" "argocd" {
  name         = local.argocd_name
  map          = google_certificate_manager_certificate_map.argocd.name
  hostname     = local.gke.argocd_hostname
  certificates = [google_certificate_manager_certificate.argocd.id]
}

# Read at apply time and passed on; in neither the plan nor the state.
ephemeral "google_secret_manager_secret_version" "argocd_iap_client" {
  count = local.argocd_has_client ? 1 : 0

  secret = local.gke.argocd_iap_secret_id
}

resource "kubernetes_secret_v1" "argocd_iap_client" {
  count = local.argocd_has_client ? 1 : 0

  metadata {
    name      = "argocd-iap-client"
    namespace = kubernetes_namespace_v1.argocd.metadata[0].name
    labels    = local.labels
  }

  # GKE reads the entry `key`.
  data_wo = {
    key = ephemeral.google_secret_manager_secret_version.argocd_iap_client[0].secret_data
  }
  data_wo_revision = local.argocd_iap_secret_revision
}

# A chart, because plain Terraform objects of these kinds cannot be planned
# before the cluster exists.
resource "helm_release" "argocd_access" {
  count = var.argocd_public ? 1 : 0

  name      = "argocd-access"
  namespace = kubernetes_namespace_v1.argocd.metadata[0].name
  chart     = "${path.module}/charts/argocd-access"

  values = [yamlencode({
    hostname       = local.gke.argocd_hostname
    addressName    = google_compute_global_address.argocd.name
    certificateMap = google_certificate_manager_certificate_map.argocd.name
    sslPolicy      = google_compute_ssl_policy.api.name
    iap = {
      clientId   = local.gke.argocd_iap_client_id
      secretName = one(kubernetes_secret_v1.argocd_iap_client[*].metadata[0].name)
    }
  })]

  lifecycle {
    precondition {
      condition     = local.argocd_has_client
      error_message = "argocd_public needs the sign-in client: set argocd_iap_client_id in terraform/gke/argocd_access.tf and apply that folder first."
    }
  }

  depends_on = [helm_release.argocd, google_certificate_manager_certificate_map_entry.argocd]
}
