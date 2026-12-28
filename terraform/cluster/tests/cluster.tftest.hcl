# Run with: terraform test (from terraform/cluster/). No credentials, state or
# network needed. Google and Kubernetes are mocked; AWS renders real policy
# JSON with dummy keys, as in terraform/gke/tests.

mock_provider "google" {}
mock_provider "kubernetes" {}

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
    condition = alltrue([for b in [kubernetes_role_binding_v1.ci_edit, kubernetes_role_binding_v1.ci_gateway] :
      [for s in b.subject : { kind = s.kind, name = s.name }] == [{ kind = "User", name = "cashight-gke-ci@cashight.iam.gserviceaccount.com" }]
    ])
    error_message = "only the release account"
  }

  assert {
    condition = (
      kubernetes_role_binding_v1.ci_edit.role_ref[0].name == "edit" &&
      kubernetes_role_binding_v1.ci_gateway.role_ref[0].name == "cashight-ci-gateway" &&
      [for r in kubernetes_role_v1.ci_gateway.rule : toset(r.resources)] == [toset(["gateways", "httproutes"]), toset(["gcpgatewaypolicies", "healthcheckpolicies"])]
    )
    error_message = "edit, plus the Gateway kinds it does not cover"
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
