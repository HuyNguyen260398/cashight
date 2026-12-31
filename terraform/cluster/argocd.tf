# Argo CD: applies clusters/<cluster_name> of the branch `deploy` to this
# cluster (docs/superpowers/specs/2026-12-30-gitops-argocd-design.md). It is
# reached by tunnel (docs/runbooks/gke-local-access.md), and by name, behind
# Google sign-in, where argocd_access.tf opens that.
#
# Terraform owns Argo CD, its rights, and the namespace `cashight`. Argo CD owns
# only what the branch holds. Its application keeps nothing here that Git and
# this folder do not have, so a new cluster needs no backup of it.

locals {
  # Read by scripts/gke/check-argocd.sh.
  argocd_chart_version      = "10.20.14" # Argo CD 3.6.7
  argocd_apps_chart_version = "2.0.10"

  argocd_repository = "https://github.com/${local.github_repository}"
  github_repository = "HuyNguyen260398/cashight"
  argocd_cluster    = "https://kubernetes.default.svc" # the cluster it runs in

  # API group -> the kinds in deploy/gke/base, as the project names them and as
  # RBAC names them.
  argocd_kinds = {
    ""                          = { ConfigMap = "configmaps", Service = "services", ServiceAccount = "serviceaccounts" }
    "apps"                      = { Deployment = "deployments" }
    "policy"                    = { PodDisruptionBudget = "poddisruptionbudgets" }
    "gateway.networking.k8s.io" = { Gateway = "gateways", HTTPRoute = "httproutes" }
    "networking.gke.io"         = { GCPGatewayPolicy = "gcpgatewaypolicies", HealthCheckPolicy = "healthcheckpolicies" }
  }

  # What argocd_mode adds to the application's syncPolicy.
  argocd_sync = {
    none   = {}
    manual = {}
    # Each release brings a ConfigMap with a new name. Without prune the previous
    # one stays, and the application is never in sync again. With PruneLast
    # (below) it goes last, so a pod of the previous release keeps it until the
    # new pods are healthy.
    auto = { automated = { prune = true, selfHeal = false } }
    heal = { automated = { prune = true, selfHeal = true } }
  }
}

resource "kubernetes_namespace_v1" "argocd" {
  metadata {
    name   = "argocd"
    labels = local.labels
  }
}

# If the first install fails, Terraform wants to replace it: apply again with
# --allow-destroy helm_release.argocd.
resource "helm_release" "argocd" {
  name       = "argocd"
  namespace  = kubernetes_namespace_v1.argocd.metadata[0].name
  repository = "https://argoproj.github.io/argo-helm"
  chart      = "argo-cd"
  version    = local.argocd_chart_version
  timeout    = 900 # Autopilot may have to start a machine first

  values = [file("${path.module}/argocd-values.yaml")]

  depends_on = [kubernetes_role_binding_v1.argocd_deploy]
}

# A release of its own: these objects need the definitions the one above
# installs.
resource "helm_release" "argocd_app" {
  count = var.argocd_mode == "none" ? 0 : 1

  name       = "argocd-app"
  namespace  = kubernetes_namespace_v1.argocd.metadata[0].name
  repository = "https://argoproj.github.io/argo-helm"
  chart      = "argocd-apps"
  version    = local.argocd_apps_chart_version

  values = [yamlencode({
    projects = {
      cashight = {
        namespace                = kubernetes_namespace_v1.argocd.metadata[0].name
        description              = "The Cashight API"
        sourceRepos              = [local.argocd_repository]
        destinations             = [{ server = local.argocd_cluster, namespace = kubernetes_namespace_v1.cashight.metadata[0].name }]
        clusterResourceWhitelist = []
        namespaceResourceWhitelist = flatten([
          for group, kinds in local.argocd_kinds : [for kind in keys(kinds) : { group = group, kind = kind }]
        ])
      }
    }

    # No finalizer: deleting the application must leave the API running.
    applications = {
      cashight = {
        namespace = kubernetes_namespace_v1.argocd.metadata[0].name
        project   = "cashight"
        # The API server does the comparing. Argo CD's own comparison would for
        # ever report the defaults Kubernetes fills in inside the lists of the
        # Gateway and the HTTPRoutes.
        additionalAnnotations = { "argocd.argoproj.io/compare-options" = "ServerSideDiff=true" }
        source = {
          repoURL        = local.argocd_repository
          targetRevision = "deploy"
          path           = "clusters/${var.cluster_name}"
        }
        destination = {
          server    = local.argocd_cluster
          namespace = kubernetes_namespace_v1.cashight.metadata[0].name
        }
        # GKE's Gateway controller replaces this value within seconds of every
        # apply. RespectIgnoreDifferences leaves it alone when syncing too.
        ignoreDifferences = [{
          kind         = "Service"
          name         = "cashight-api"
          jsonPointers = ["/metadata/annotations/cloud.google.com~1neg"]
        }]
        syncPolicy = merge(local.argocd_sync[var.argocd_mode], {
          syncOptions = concat(["RespectIgnoreDifferences=true"], contains(["auto", "heal"], var.argocd_mode) ? ["PruneLast=true"] : [])
          retry       = { limit = 3, backoff = { duration = "5s", factor = 2, maxDuration = "1m" } }
        })
      }
    }
  })]

  depends_on = [helm_release.argocd]
}

# ── Rights ───────────────────────────────────────────────────────────────────

# All that Argo CD may change outside its own namespace.
resource "kubernetes_role_v1" "argocd_deploy" {
  metadata {
    name      = "argocd-deploy"
    namespace = kubernetes_namespace_v1.cashight.metadata[0].name
  }

  dynamic "rule" {
    for_each = local.argocd_kinds

    content {
      api_groups = [rule.key]
      resources  = values(rule.value)
      verbs      = ["get", "list", "watch", "create", "update", "patch", "delete"]
    }
  }
}

resource "kubernetes_role_binding_v1" "argocd_deploy" {
  metadata {
    name      = "argocd-deploy"
    namespace = kubernetes_namespace_v1.cashight.metadata[0].name
  }

  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "Role"
    name      = kubernetes_role_v1.argocd_deploy.metadata[0].name
  }

  subject {
    kind      = "ServiceAccount"
    name      = "argocd-application-controller"
    namespace = kubernetes_namespace_v1.argocd.metadata[0].name
  }
}

# The release reads whether Argo CD has applied its commit.
resource "kubernetes_role_v1" "ci_argocd_read" {
  metadata {
    name      = "cashight-ci-read"
    namespace = kubernetes_namespace_v1.argocd.metadata[0].name
  }

  rule {
    api_groups = ["argoproj.io"]
    resources  = ["applications"]
    verbs      = ["get", "list", "watch"]
  }
}

resource "kubernetes_role_binding_v1" "ci_argocd_read" {
  metadata {
    name      = "cashight-ci-read"
    namespace = kubernetes_namespace_v1.argocd.metadata[0].name
  }

  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "Role"
    name      = kubernetes_role_v1.ci_argocd_read.metadata[0].name
  }

  subject {
    api_group = "rbac.authorization.k8s.io"
    kind      = "User"
    name      = local.ci_kubernetes_user
  }
}
