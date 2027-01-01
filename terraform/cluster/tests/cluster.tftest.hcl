# Run with: terraform test (from terraform/cluster/). No credentials, state or
# network needed. Google, Kubernetes and Helm are mocked; AWS renders real policy
# JSON with dummy keys, as in terraform/gke/tests.

mock_provider "google" {}
mock_provider "kubernetes" {}
mock_provider "helm" {}

provider "aws" {
  region                      = "ap-southeast-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
}

variables {
  cluster_name = "cashight-gke"
  project_id   = "cashight"
}

override_data {
  target = data.aws_caller_identity.current
  values = { account_id = "111122223333" }
}

override_data {
  target = data.terraform_remote_state.data
  values = {
    outputs = {
      uploads_bucket_arn      = "arn:aws:s3:::cashight-gcp-uploads-111122223333"
      cost_exports_bucket_arn = "arn:aws:s3:::cashight-gcp-cost-exports-111122223333"
    }
  }
}

override_data {
  target = data.terraform_remote_state.shared
  values = {
    outputs = {
      statements_bucket_name = "cashight-statements"
      table_arn              = "arn:aws:dynamodb:ap-southeast-1:111122223333:table/cashight"
    }
  }
}

override_data {
  target = data.terraform_remote_state.gke
  values = {
    outputs = {
      api_hostname             = "api.cashight.nghuy.link"
      api_dns_authorization_id = "projects/cashight/locations/global/dnsAuthorizations/cashight-gke-api"
      artifact_registry_name   = "cashight"
      ci_service_account_email = "cashight-gke-ci@cashight.iam.gserviceaccount.com"

      argocd_hostname             = "argocd.cashight.nghuy.link"
      argocd_dns_authorization_id = "projects/cashight/locations/global/dnsAuthorizations/cashight-gke-argocd"
      argocd_iap_client_id        = "123-test.apps.googleusercontent.com"
      argocd_iap_secret_id        = "cashight-argocd-iap-client"
    }
  }
}

override_resource {
  override_during = plan
  target          = aws_iam_openid_connect_provider.gke
  values          = { arn = "arn:aws:iam::111122223333:oidc-provider/test-issuer" }
}

override_resource {
  override_during = plan
  target          = google_service_account.nodes
  values          = { email = "cashight-gke-nodes@cashight.iam.gserviceaccount.com" }
}

run "names_come_from_the_cluster_name" {
  command = plan

  assert {
    condition = alltrue([for n in [
      google_container_cluster.this.name,
      google_compute_network.this.name,
      google_compute_subnetwork.this.name,
      google_certificate_manager_certificate_map.api.name,
    ] : n == "cashight-gke"])
    error_message = "cluster, network, subnet and certificate map"
  }

  assert {
    condition = alltrue([for n in [
      google_compute_global_address.api.name,
      google_compute_ssl_policy.api.name,
      google_certificate_manager_certificate.api.name,
      google_certificate_manager_certificate_map_entry.api.name,
      aws_iam_role.api.name,
      aws_iam_role_policy.api.name,
    ] : n == "cashight-gke-api"])
    error_message = "IP, TLS policy, certificate, map entry and API role"
  }

  assert {
    condition     = google_service_account.nodes.account_id == "cashight-gke-nodes"
    error_message = "the machines' account"
  }
}

run "a_later_cluster_gets_its_own_names" {
  command = plan

  variables {
    cluster_name = "cashight-gke-2"
  }

  assert {
    condition = (
      google_container_cluster.this.name == "cashight-gke-2" &&
      google_compute_global_address.api.name == "cashight-gke-2-api" &&
      aws_iam_role.api.name == "cashight-gke-2-api"
    )
    error_message = "the next migration builds beside this cluster"
  }
}

run "same_cluster_settings" {
  command = plan

  assert {
    condition = (
      google_container_cluster.this.enable_autopilot == true &&
      google_container_cluster.this.location == "asia-southeast1" &&
      google_container_cluster.this.release_channel[0].channel == "REGULAR" &&
      google_container_cluster.this.gateway_api_config[0].channel == "CHANNEL_STANDARD" &&
      google_container_cluster.this.deletion_protection == true
    )
    error_message = "a protected regional Autopilot cluster on the REGULAR channel"
  }

  assert {
    condition = (
      google_container_cluster.this.control_plane_endpoints_config[0].ip_endpoints_config[0].enabled == false &&
      google_container_cluster.this.control_plane_endpoints_config[0].dns_endpoint_config[0].allow_external_traffic == true
    )
    error_message = "the control plane has a DNS endpoint only"
  }

  assert {
    condition     = jsonencode(google_container_cluster.this.monitoring_config[0].enable_components) == jsonencode(["SYSTEM_COMPONENTS"])
    error_message = "only the free system metrics are collected"
  }

  assert {
    condition     = google_container_cluster.this.resource_labels == tomap({ environment = "gke", project = "cashight", managed-by = "terraform" })
    error_message = "labels"
  }

  assert {
    condition = (
      google_compute_subnetwork.this.ip_cidr_range == "10.20.0.0/20" &&
      google_compute_ssl_policy.api.min_tls_version == "TLS_1_2" &&
      google_compute_ssl_policy.api.profile == "RESTRICTED"
    )
    error_message = "today's address range and TLS policy"
  }
}

run "machines_use_their_own_account" {
  command = plan

  assert {
    condition     = google_container_cluster.this.cluster_autoscaling[0].auto_provisioning_defaults[0].service_account == "cashight-gke-nodes@cashight.iam.gserviceaccount.com"
    error_message = "not the project's default Compute Engine account"
  }
}

run "machine_account_has_two_grants" {
  command = plan

  assert {
    condition = (
      google_project_iam_member.nodes_default.role == "roles/container.defaultNodeServiceAccount" &&
      google_artifact_registry_repository_iam_member.nodes_reader.role == "roles/artifactregistry.reader" &&
      google_artifact_registry_repository_iam_member.nodes_reader.repository == "cashight" &&
      alltrue([for m in [google_project_iam_member.nodes_default.member, google_artifact_registry_repository_iam_member.nodes_reader.member] : m == "serviceAccount:cashight-gke-nodes@cashight.iam.gserviceaccount.com"])
    )
    error_message = "write logs and metrics, and pull this stack's images"
  }
}

run "api_role_trusts_one_subject" {
  command = plan

  assert {
    condition     = aws_iam_openid_connect_provider.gke.url == "https://container.googleapis.com/v1/projects/cashight/locations/asia-southeast1/clusters/cashight-gke"
    error_message = "this cluster's issuer"
  }

  # The document is read at apply (it depends on the new OIDC provider), but a
  # deferred data source keeps its configured blocks, so the test reads those.
  assert {
    condition = (
      length(data.aws_iam_policy_document.api_assume_role.statement) == 1 &&
      data.aws_iam_policy_document.api_assume_role.statement[0].effect == "Allow" &&
      data.aws_iam_policy_document.api_assume_role.statement[0].actions == toset(["sts:AssumeRoleWithWebIdentity"]) &&
      one(data.aws_iam_policy_document.api_assume_role.statement[0].principals).identifiers == toset(["arn:aws:iam::111122223333:oidc-provider/test-issuer"])
    )
    error_message = "one statement, for this cluster's OIDC provider"
  }

  assert {
    condition = { for c in data.aws_iam_policy_document.api_assume_role.statement[0].condition : c.variable => "${c.test} ${join(",", c.values)}" } == {
      "container.googleapis.com/v1/projects/cashight/locations/asia-southeast1/clusters/cashight-gke:sub" = "StringEquals system:serviceaccount:cashight:cashight-api"
      "container.googleapis.com/v1/projects/cashight/locations/asia-southeast1/clusters/cashight-gke:aud" = "StringEquals sts.amazonaws.com"
    }
    error_message = "one subject and one audience"
  }
}

run "certificate_uses_the_lasting_approval" {
  command = plan

  assert {
    condition = (
      google_certificate_manager_certificate.api.managed[0].domains == tolist(["api.cashight.nghuy.link"]) &&
      google_certificate_manager_certificate.api.managed[0].dns_authorizations == tolist(["projects/cashight/locations/global/dnsAuthorizations/cashight-gke-api"]) &&
      google_certificate_manager_certificate_map_entry.api.hostname == "api.cashight.nghuy.link"
    )
    error_message = "the approval belongs to terraform/gke and outlives this cluster"
  }
}

run "namespace_and_release_rights" {
  command = plan

  assert {
    condition = (
      kubernetes_namespace_v1.cashight.metadata[0].name == "cashight" &&
      kubernetes_limit_range_v1.defaults.spec[0].limit[0].default_request == tomap({ cpu = "250m", memory = "256Mi" })
    )
    error_message = "namespace and container defaults"
  }

  assert {
    condition = alltrue([for b in [kubernetes_role_binding_v1.ci_view, kubernetes_role_binding_v1.ci_gateway] :
      [for s in b.subject : { kind = s.kind, name = s.name }] == [{ kind = "User", name = "cashight-gke-ci@cashight.iam.gserviceaccount.com" }]
    ])
    error_message = "only the release account"
  }

  assert {
    condition = (
      kubernetes_role_binding_v1.ci_view.role_ref[0].kind == "ClusterRole" &&
      kubernetes_role_binding_v1.ci_view.role_ref[0].name == "view" &&
      kubernetes_role_binding_v1.ci_gateway.role_ref[0].name == "cashight-ci-gateway" &&
      [for r in kubernetes_role_v1.ci_gateway.rule : toset(r.resources)] == [toset(["gateways", "httproutes"]), toset(["gcpgatewaypolicies", "healthcheckpolicies"])]
    )
    error_message = "view, plus the Gateway kinds it does not cover"
  }

  # Argo CD applies the release.
  assert {
    condition     = alltrue([for r in kubernetes_role_v1.ci_gateway.rule : toset(r.verbs) == toset(["get", "list", "watch"])])
    error_message = "the release changes nothing on the cluster"
  }
}

run "bad_name_is_refused" {
  command = plan

  variables {
    cluster_name = "test"
  }

  expect_failures = [var.cluster_name]
}

run "extended_channel_is_refused" {
  command = plan

  variables {
    release_channel = "EXTENDED"
  }

  expect_failures = [var.release_channel]
}

# ── Argo CD (docs/superpowers/specs/2026-12-30-gitops-argocd-design.md) ──────

run "argocd_is_pinned_and_heals_by_default" {
  command = plan

  assert {
    condition = (
      helm_release.argocd.repository == "https://argoproj.github.io/argo-helm" &&
      helm_release.argocd.chart == "argo-cd" &&
      helm_release.argocd.version == "10.20.14" &&
      helm_release.argocd.namespace == "argocd" &&
      kubernetes_namespace_v1.argocd.metadata[0].name == "argocd"
    )
    error_message = "the pinned chart, in a namespace of its own"
  }

  assert {
    condition     = yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.syncPolicy.automated == { prune = true, selfHeal = true }
    error_message = "a new cluster deploys itself from Git"
  }
}

run "argocd_none" {
  command = plan

  variables {
    argocd_mode = "none"
  }

  assert {
    condition     = length(helm_release.argocd_app) == 0
    error_message = "none: no application"
  }
}

run "argocd_manual" {
  command = plan

  variables {
    argocd_mode = "manual"
  }

  assert {
    condition = (
      helm_release.argocd_app[0].chart == "argocd-apps" &&
      helm_release.argocd_app[0].version == "2.0.10" &&
      helm_release.argocd_app[0].namespace == "argocd"
    )
    error_message = "the pinned chart for the application and its project"
  }

  assert {
    condition = (
      keys(yamldecode(helm_release.argocd_app[0].values[0]).applications) == ["cashight"] &&
      yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.project == "cashight" &&
      yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.source == {
        repoURL        = "https://github.com/HuyNguyen260398/cashight"
        targetRevision = "deploy"
        path           = "clusters/cashight-gke"
      } &&
      yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.destination == {
        server    = "https://kubernetes.default.svc"
        namespace = "cashight"
      }
    )
    error_message = "this cluster's folder on the deploy branch, into cashight"
  }

  assert {
    condition     = !can(yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.finalizers)
    error_message = "a finalizer would delete the API together with the application"
  }

  assert {
    condition = (
      !can(yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.syncPolicy.automated) &&
      yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.syncPolicy.retry.limit == 3
    )
    error_message = "manual: nothing syncs by itself"
  }

  # Kubernetes fills in defaults inside the lists of a Gateway and an HTTPRoute;
  # compared by Argo CD itself, they would differ for ever.
  assert {
    condition     = yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.additionalAnnotations == { "argocd.argoproj.io/compare-options" = "ServerSideDiff=true" }
    error_message = "the API server does the comparing"
  }

  assert {
    condition = (
      yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.ignoreDifferences == [{
        kind         = "Service"
        name         = "cashight-api"
        jsonPointers = ["/metadata/annotations/cloud.google.com~1neg"]
      }] &&
      yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.syncPolicy.syncOptions == ["RespectIgnoreDifferences=true"]
    )
    error_message = "GKE's own annotation is neither reported nor overwritten"
  }

  assert {
    condition = (
      yamldecode(helm_release.argocd_app[0].values[0]).projects.cashight.sourceRepos == ["https://github.com/HuyNguyen260398/cashight"] &&
      yamldecode(helm_release.argocd_app[0].values[0]).projects.cashight.destinations == [{ server = "https://kubernetes.default.svc", namespace = "cashight" }] &&
      yamldecode(helm_release.argocd_app[0].values[0]).projects.cashight.clusterResourceWhitelist == []
    )
    error_message = "one repository, one namespace, nothing cluster-wide"
  }

  assert {
    condition = toset([for k in yamldecode(helm_release.argocd_app[0].values[0]).projects.cashight.namespaceResourceWhitelist : "${k.group}/${k.kind}"]) == toset([
      "/ConfigMap", "/Service", "/ServiceAccount", "apps/Deployment", "policy/PodDisruptionBudget",
      "gateway.networking.k8s.io/Gateway", "gateway.networking.k8s.io/HTTPRoute",
      "networking.gke.io/GCPGatewayPolicy", "networking.gke.io/HealthCheckPolicy",
    ])
    error_message = "exactly the kinds in deploy/gke/base"
  }
}

run "argocd_auto" {
  command = plan

  variables {
    argocd_mode = "auto"
  }

  assert {
    condition = (
      yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.syncPolicy.automated == { prune = true, selfHeal = false } &&
      yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.syncPolicy.syncOptions == ["RespectIgnoreDifferences=true", "PruneLast=true"]
    )
    error_message = "auto: follows Git and removes old objects last, or it is never in sync after a release; leaves manual changes alone"
  }
}

run "argocd_heal" {
  command = plan

  variables {
    argocd_mode  = "heal"
    cluster_name = "cashight-gke-2"
  }

  assert {
    condition = (
      yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.syncPolicy.automated == { prune = true, selfHeal = true } &&
      yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.syncPolicy.syncOptions == ["RespectIgnoreDifferences=true", "PruneLast=true"]
    )
    error_message = "heal: undoes manual changes, and removes old objects last"
  }

  assert {
    condition     = yamldecode(helm_release.argocd_app[0].values[0]).applications.cashight.source.path == "clusters/cashight-gke-2"
    error_message = "each cluster reads its own folder"
  }
}

run "argocd_unknown_mode_is_refused" {
  command = plan

  variables {
    argocd_mode = "on"
  }

  expect_failures = [var.argocd_mode]
}

run "argocd_writes_only_in_cashight" {
  command = plan

  assert {
    condition = (
      kubernetes_role_v1.argocd_deploy.metadata[0].namespace == "cashight" &&
      { for r in kubernetes_role_v1.argocd_deploy.rule : one(r.api_groups) => toset(r.resources) } == {
        ""                          = toset(["configmaps", "services", "serviceaccounts"])
        "apps"                      = toset(["deployments"])
        "policy"                    = toset(["poddisruptionbudgets"])
        "gateway.networking.k8s.io" = toset(["gateways", "httproutes"])
        "networking.gke.io"         = toset(["gcpgatewaypolicies", "healthcheckpolicies"])
      } &&
      alltrue([for r in kubernetes_role_v1.argocd_deploy.rule : toset(r.verbs) == toset(["get", "list", "watch", "create", "update", "patch", "delete"])])
    )
    error_message = "the kinds it applies, in cashight"
  }

  assert {
    condition = (
      kubernetes_role_binding_v1.argocd_deploy.metadata[0].namespace == "cashight" &&
      kubernetes_role_binding_v1.argocd_deploy.role_ref[0].name == kubernetes_role_v1.argocd_deploy.metadata[0].name &&
      [for s in kubernetes_role_binding_v1.argocd_deploy.subject : "${s.kind} ${s.namespace}/${s.name}"] == ["ServiceAccount argocd/argocd-application-controller"]
    )
    error_message = "only Argo CD's application controller"
  }
}

run "release_reads_argocd_status" {
  command = plan

  assert {
    condition = (
      kubernetes_role_v1.ci_argocd_read.metadata[0].namespace == "argocd" &&
      [for r in kubernetes_role_v1.ci_argocd_read.rule : { g = toset(r.api_groups), r = toset(r.resources), v = toset(r.verbs) }] == [
        { g = toset(["argoproj.io"]), r = toset(["applications"]), v = toset(["get", "list", "watch"]) }
      ]
    )
    error_message = "read applications, nothing else"
  }

  assert {
    condition = (
      kubernetes_role_binding_v1.ci_argocd_read.metadata[0].namespace == "argocd" &&
      kubernetes_role_binding_v1.ci_argocd_read.role_ref[0].name == kubernetes_role_v1.ci_argocd_read.metadata[0].name &&
      [for s in kubernetes_role_binding_v1.ci_argocd_read.subject : "${s.kind} ${s.name}"] == ["User cashight-gke-ci@cashight.iam.gserviceaccount.com"]
    )
    error_message = "only the release account"
  }
}

# ── Argo CD's own name (docs/superpowers/specs/2026-12-30-argocd-domain-design.md) ──

run "argocd_is_closed_by_default" {
  command = plan

  assert {
    condition     = length(helm_release.argocd_access) == 0
    error_message = "no entry point until argocd_public says so"
  }

  # Closing removes the entry point alone: the sign-in must keep working while
  # Google takes the load balancer down.
  assert {
    condition     = length(kubernetes_secret_v1.argocd_iap_client) == 1
    error_message = "the client secret is there as soon as there is a client"
  }

  # Always there: apply-cluster.sh never destroys a Google object, so closing
  # the entry point must not ask for it.
  assert {
    condition = (
      google_compute_global_address.argocd.name == "cashight-gke-argocd" &&
      google_certificate_manager_certificate_map.argocd.name == "cashight-gke-argocd" &&
      google_certificate_manager_certificate_map_entry.argocd.hostname == "argocd.cashight.nghuy.link" &&
      google_certificate_manager_certificate.argocd.managed[0].domains == tolist(["argocd.cashight.nghuy.link"]) &&
      google_certificate_manager_certificate.argocd.managed[0].dns_authorizations == tolist(["projects/cashight/locations/global/dnsAuthorizations/cashight-gke-argocd"])
    )
    error_message = "an address and a certificate of its own"
  }

  assert {
    condition = (
      google_compute_global_address.api.name == "cashight-gke-api" &&
      google_certificate_manager_certificate.api.managed[0].domains == tolist(["api.cashight.nghuy.link"]) &&
      google_certificate_manager_certificate_map.api.name == "cashight-gke"
    )
    error_message = "the API's entry point is not touched"
  }
}

run "argocd_opens_behind_the_sign_in" {
  command = plan

  variables {
    argocd_public = true
  }

  assert {
    condition = yamldecode(helm_release.argocd_access[0].values[0]) == {
      hostname       = "argocd.cashight.nghuy.link"
      addressName    = "cashight-gke-argocd"
      certificateMap = "cashight-gke-argocd"
      sslPolicy      = "cashight-gke-api"
      iap            = { clientId = "123-test.apps.googleusercontent.com", secretName = "argocd-iap-client" }
    }
    error_message = "its own address and certificate, the API's TLS policy, and the sign-in client"
  }

  assert {
    condition = (
      helm_release.argocd_access[0].namespace == "argocd" &&
      kubernetes_secret_v1.argocd_iap_client[0].metadata[0].namespace == "argocd" &&
      kubernetes_secret_v1.argocd_iap_client[0].metadata[0].name == "argocd-iap-client" &&
      kubernetes_secret_v1.argocd_iap_client[0].data_wo_revision == local.argocd_iap_secret_revision
    )
    error_message = "the client secret, in a write-only field"
  }
}

run "argocd_cannot_open_without_a_sign_in_client" {
  command = plan

  variables {
    argocd_public = true
  }

  override_data {
    target = data.terraform_remote_state.gke
    values = {
      outputs = {
        api_hostname                = "api.cashight.nghuy.link"
        api_dns_authorization_id    = "projects/cashight/locations/global/dnsAuthorizations/cashight-gke-api"
        artifact_registry_name      = "cashight"
        ci_service_account_email    = "cashight-gke-ci@cashight.iam.gserviceaccount.com"
        argocd_hostname             = "argocd.cashight.nghuy.link"
        argocd_dns_authorization_id = "projects/cashight/locations/global/dnsAuthorizations/cashight-gke-argocd"
        argocd_iap_client_id        = ""
        argocd_iap_secret_id        = "cashight-argocd-iap-client"
      }
    }
  }

  expect_failures = [helm_release.argocd_access]
}

run "no_client_secret_before_there_is_a_client" {
  command = plan

  override_data {
    target = data.terraform_remote_state.gke
    values = {
      outputs = {
        api_hostname                = "api.cashight.nghuy.link"
        api_dns_authorization_id    = "projects/cashight/locations/global/dnsAuthorizations/cashight-gke-api"
        artifact_registry_name      = "cashight"
        ci_service_account_email    = "cashight-gke-ci@cashight.iam.gserviceaccount.com"
        argocd_hostname             = "argocd.cashight.nghuy.link"
        argocd_dns_authorization_id = "projects/cashight/locations/global/dnsAuthorizations/cashight-gke-argocd"
        argocd_iap_client_id        = ""
        argocd_iap_secret_id        = "cashight-argocd-iap-client"
      }
    }
  }

  assert {
    condition     = length(kubernetes_secret_v1.argocd_iap_client) == 0
    error_message = "the owner has stored nothing yet; reading it would fail"
  }
}

run "argocd_emails_three_problems" {
  command = plan

  variables {
    alert_email = "owner@example.com"
  }

  assert {
    condition = toset([for key in keys(nonsensitive(kubernetes_config_map_v1.argocd_notifications.data)) : key if startswith(key, "trigger.")]) == toset([
      "trigger.on-sync-failed", "trigger.on-health-degraded", "trigger.on-sync-status-unknown"
    ])
    error_message = "exactly three reasons to email"
  }

  # A trigger that names a missing template would never send.
  assert {
    condition = alltrue([
      for key, value in nonsensitive(kubernetes_config_map_v1.argocd_notifications.data) :
      alltrue([for template in yamldecode(value)[0].send : contains(keys(nonsensitive(kubernetes_config_map_v1.argocd_notifications.data)), "template.${template}")])
      if startswith(key, "trigger.")
    ])
    error_message = "every trigger has its template"
  }

  assert {
    condition = (
      yamldecode(nonsensitive(kubernetes_config_map_v1.argocd_notifications.data["service.email"])).username == "$email-username" &&
      yamldecode(nonsensitive(kubernetes_config_map_v1.argocd_notifications.data["service.email"])).password == "$email-password" &&
      yamldecode(nonsensitive(kubernetes_config_map_v1.argocd_notifications.data["service.email"])).from == "$email-username"
    )
    error_message = "the login comes from argocd-notifications-secret"
  }

  assert {
    condition = (
      yamldecode(nonsensitive(kubernetes_config_map_v1.argocd_notifications.data["subscriptions"]))[0].recipients == ["email:owner@example.com"] &&
      toset(yamldecode(nonsensitive(kubernetes_config_map_v1.argocd_notifications.data["subscriptions"]))[0].triggers) == toset(["on-sync-failed", "on-health-degraded", "on-sync-status-unknown"])
    )
    error_message = "alert_email gets all three"
  }

  assert {
    condition     = issensitive(kubernetes_config_map_v1.argocd_notifications.data["subscriptions"]) && !issensitive(kubernetes_config_map_v1.argocd_notifications.data["service.email"])
    error_message = "a plan hides the address, and only the address"
  }

  # Both are made elsewhere: the settings in argocd_email.tf, the Secret by hand.
  assert {
    condition = (
      yamldecode(helm_release.argocd.values[0]).notifications.enabled &&
      !yamldecode(helm_release.argocd.values[0]).notifications.secret.create &&
      !yamldecode(helm_release.argocd.values[0]).notifications.cm.create
    )
    error_message = "the chart runs notifications, but makes neither the Secret nor the settings"
  }
}

run "argocd_emails_nobody_by_default" {
  command = plan

  variables {
    alert_email = ""
  }

  assert {
    condition     = length(yamldecode(nonsensitive(kubernetes_config_map_v1.argocd_notifications.data["subscriptions"]))) == 0
    error_message = "no address, no email"
  }
}

run "argocd_bad_address_is_refused" {
  command = plan

  variables {
    alert_email = "owner"
  }

  expect_failures = [var.alert_email]
}
