# The namespace `cashight` and what the release may read in it. Everything else
# there is applied by Argo CD from the branch deploy (argocd.tf).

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
  ci_kubernetes_user = local.gke.ci_service_account_email
}

# The release only looks: at the ReplicaSets here, at the Gateway below, and at
# Argo CD's status (argocd.tf). `view` leaves out Secrets.
resource "kubernetes_role_binding_v1" "ci_view" {
  metadata {
    name      = "cashight-ci-view"
    namespace = kubernetes_namespace_v1.cashight.metadata[0].name
  }

  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "ClusterRole"
    name      = "view"
  }

  subject {
    api_group = "rbac.authorization.k8s.io"
    kind      = "User"
    name      = local.ci_kubernetes_user
  }
}

# ClusterRole `view` covers only CRDs that opt into aggregation, which the
# Gateway API and GKE's own policies may not.
resource "kubernetes_role_v1" "ci_gateway" {
  metadata {
    name      = "cashight-ci-gateway"
    namespace = kubernetes_namespace_v1.cashight.metadata[0].name
  }

  rule {
    api_groups = ["gateway.networking.k8s.io"]
    resources  = ["gateways", "httproutes"]
    verbs      = ["get", "list", "watch"]
  }

  rule {
    api_groups = ["networking.gke.io"]
    resources  = ["gcpgatewaypolicies", "healthcheckpolicies"]
    verbs      = ["get", "list", "watch"]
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

  subject {
    api_group = "rbac.authorization.k8s.io"
    kind      = "User"
    name      = local.ci_kubernetes_user
  }
}
