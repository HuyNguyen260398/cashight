# Cluster-scoped and RBAC objects CI cannot create itself: CI's rights are
# namespace-scoped (spec §4.2). Everything else in `cashight` is applied by
# the release workflow from deploy/gke.

resource "kubernetes_namespace_v1" "cashight" {
  metadata {
    name   = "cashight"
    labels = local.labels
  }
}

# Autopilot bills requests, so a container that sets none must not get
# Autopilot's larger defaults by accident.
resource "kubernetes_limit_range_v1" "defaults" {
  metadata {
    name      = "cashight-defaults"
    namespace = kubernetes_namespace_v1.cashight.metadata[0].name
  }

  spec {
    limit {
      type = "Container"

      default_request = {
        cpu    = "250m"
        memory = "256Mi"
      }

      default = {
        cpu    = "250m"
        memory = "256Mi"
      }
    }
  }
}

locals {
  # GKE maps a Google service account to a Kubernetes user named by its email.
  ci_kubernetes_users = [google_service_account.ci.email, google_service_account.release.email]
}

resource "kubernetes_role_binding_v1" "ci_edit" {
  metadata {
    name      = "cashight-ci-edit"
    namespace = kubernetes_namespace_v1.cashight.metadata[0].name
  }

  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "ClusterRole"
    name      = "edit"
  }

  dynamic "subject" {
    for_each = local.ci_kubernetes_users
    content {
      api_group = "rbac.authorization.k8s.io"
      kind      = "User"
      name      = subject.value
    }
  }
}

# ClusterRole `edit` covers only CRDs that opt into aggregation, which the
# Gateway API and GKE's own policies may not (Review Focus 7).
resource "kubernetes_role_v1" "ci_gateway" {
  metadata {
    name      = "cashight-ci-gateway"
    namespace = kubernetes_namespace_v1.cashight.metadata[0].name
  }

  rule {
    api_groups = ["gateway.networking.k8s.io"]
    resources  = ["gateways", "httproutes"]
    verbs      = ["get", "list", "watch", "create", "update", "patch", "delete"]
  }

  rule {
    api_groups = ["networking.gke.io"]
    resources  = ["gcpgatewaypolicies", "healthcheckpolicies"]
    verbs      = ["get", "list", "watch", "create", "update", "patch", "delete"]
  }
}

resource "kubernetes_role_binding_v1" "ci_gateway" {
  metadata {
    name      = "cashight-ci-gateway"
    namespace = kubernetes_namespace_v1.cashight.metadata[0].name
  }

  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "Role"
    name      = kubernetes_role_v1.ci_gateway.metadata[0].name
  }

  dynamic "subject" {
    for_each = local.ci_kubernetes_users
    content {
      api_group = "rbac.authorization.k8s.io"
      kind      = "User"
      name      = subject.value
    }
  }
}
