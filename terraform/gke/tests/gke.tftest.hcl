# Run with: terraform test (from terraform/gke/). No credentials, state or
# network needed.
#
# Google is mocked. AWS runs the real provider with dummy keys and every AWS
# lookup skipped, so aws_iam_policy_document renders real JSON (a mock_provider
# would replace it with random text, and these assertions read the JSON). The
# data sources that would call AWS are overridden, and override_resource pins
# the computed IDs and ARNs the policies refer to, so the policies are fully
# known at plan time.

mock_provider "google" {}
mock_provider "google" {
  alias = "billing"
}
mock_provider "kubernetes" {}

provider "aws" {
  region                      = "ap-southeast-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
}

provider "aws" {
  alias                       = "us_east_1"
  region                      = "us-east-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
}

# Pinned, so a local terraform.tfvars (dns_live = true since go-live) does not
# change what the runs below test; runs override them where they need to.
variables {
  project_id      = "cashight"
  live_cluster    = "cashight-v2-gke"
  dns_live        = false
  enable_budget   = false
  billing_account = ""
  alert_email     = ""
}

override_data {
  target = data.aws_caller_identity.current
  values = {
    account_id = "111122223333"
    arn        = "arn:aws:iam::111122223333:user/test"
  }
}

override_data {
  target = data.aws_route53_zone.nghuy_link
  values = { zone_id = "ZTEST" }
}

override_data {
  target = data.aws_cloudfront_cache_policy.optimized
  values = { id = "cache-policy-test" }
}

override_data {
  target = data.terraform_remote_state.data
  values = {
    outputs = {
      billing_export_dataset_id = "cashight_billing_export"
      table_arn                 = "arn:aws:dynamodb:ap-southeast-1:111122223333:table/cashight-gcp"
      uploads_bucket_arn        = "arn:aws:s3:::cashight-gcp-uploads-111122223333"
      statements_bucket_arn     = "arn:aws:s3:::cashight-gcp-statements-111122223333"
      cost_exports_bucket_arn   = "arn:aws:s3:::cashight-gcp-cost-exports-111122223333"
      uploads_bucket_name       = "cashight-gcp-uploads-111122223333"
      cost_exports_bucket_name  = "cashight-gcp-cost-exports-111122223333"
    }
  }
}

# The live cluster's address, looked up by name (dns.tf).
override_data {
  target = data.google_compute_global_address.live
  values = { address = "203.0.113.10" }
}

override_data {
  target = data.terraform_remote_state.shared
  values = {
    outputs = {
      cognito_user_pool_id   = "ap-southeast-1_TEST"
      cognito_domain         = "cashight-test"
      statements_bucket_name = "cashight-statements"
      table_name             = "cashight"
      table_arn              = "arn:aws:dynamodb:ap-southeast-1:111122223333:table/cashight"
    }
  }
}

override_resource {
  override_during = plan
  target          = aws_iam_openid_connect_provider.gke
  values = {
    arn = "arn:aws:iam::111122223333:oidc-provider/container.googleapis.com/v1/projects/cashight/locations/asia-southeast1/clusters/cashight-v2-gke"
  }
}

override_resource {
  override_during = plan
  target          = aws_s3_bucket.frontend
  values = {
    arn                         = "arn:aws:s3:::cashight-gcp-frontend-111122223333"
    bucket_regional_domain_name = "cashight-gcp-frontend-111122223333.s3.ap-southeast-1.amazonaws.com"
  }
}

override_resource {
  override_during = plan
  target          = aws_cloudfront_origin_access_control.frontend
  values          = { id = "OAC-TEST" }
}

override_resource {
  override_during = plan
  target          = aws_cloudfront_function.spa_router
  values          = { arn = "arn:aws:cloudfront::111122223333:function/cashight-gcp-spa-router" }
}

override_resource {
  override_during = plan
  target          = aws_cloudfront_response_headers_policy.frontend
  values          = { id = "HEADERS-TEST" }
}

override_resource {
  override_during = plan
  target          = aws_cloudfront_distribution.frontend
  values = {
    id             = "EDISTTEST"
    arn            = "arn:aws:cloudfront::111122223333:distribution/EDISTTEST"
    domain_name    = "dtest.cloudfront.net"
    hosted_zone_id = "Z2FDTNDATAQYW2"
  }
}

override_resource {
  override_during = plan
  target          = google_certificate_manager_dns_authorization.api_main
  values = {
    id = "projects/cashight/locations/global/dnsAuthorizations/cashight-v2-gke-api-main"
    dns_resource_record = [{
      name = "_acme-challenge.api.cashight.nghuy.link."
      type = "CNAME"
      data = "main.authorize.certificatemanager.goog."
    }]
  }
}

override_resource {
  override_during = plan
  target          = google_certificate_manager_dns_authorization.api
  values = {
    id = "projects/cashight/locations/global/dnsAuthorizations/cashight-gke-api"
    dns_resource_record = [{
      name = "_acme-challenge_test.api.cashight.nghuy.link."
      type = "CNAME"
      data = "lasting.authorize.certificatemanager.goog."
    }]
  }
}

override_data {
  target = data.aws_iam_openid_connect_provider.github
  values = { arn = "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com" }
}

override_resource {
  override_during = plan
  target          = google_iam_workload_identity_pool.github
  values          = { name = "projects/407242879910/locations/global/workloadIdentityPools/github" }
}

override_resource {
  override_during = plan
  target          = google_service_account.ci
  values = {
    email = "cashight-v2-gke-ci@cashight.iam.gserviceaccount.com"
    name  = "projects/cashight/serviceAccounts/cashight-v2-gke-ci@cashight.iam.gserviceaccount.com"
  }
}

override_resource {
  override_during = plan
  target          = google_service_account.release
  values = {
    email = "cashight-gke-ci@cashight.iam.gserviceaccount.com"
    name  = "projects/cashight/serviceAccounts/cashight-gke-ci@cashight.iam.gserviceaccount.com"
  }
}

override_resource {
  override_during = plan
  target          = google_artifact_registry_repository.cashight
  values          = { name = "projects/cashight/locations/asia-southeast1/repositories/cashight" }
}

# ── Cluster ──────────────────────────────────────────────────────────────────

run "autopilot_cluster" {
  command = plan

  assert {
    condition     = google_container_cluster.this.name == "cashight-v2-gke" && google_container_cluster.this.location == "asia-southeast1"
    error_message = "one regional cluster cashight-v2-gke in asia-southeast1"
  }

  assert {
    condition     = google_container_cluster.this.enable_autopilot == true
    error_message = "the cluster is Autopilot"
  }

  assert {
    condition     = google_container_cluster.this.release_channel[0].channel == "REGULAR"
    error_message = "release channel REGULAR"
  }

  assert {
    condition     = google_container_cluster.this.gateway_api_config[0].channel == "CHANNEL_STANDARD"
    error_message = "the Gateway API is set explicitly"
  }

  assert {
    condition     = google_container_cluster.this.deletion_protection == true
    error_message = "deletion protection is on by default"
  }

  assert {
    condition     = google_container_cluster.this.resource_labels == tomap({ environment = "v2-gke", project = "cashight", managed-by = "terraform" })
    error_message = "the cluster carries the stack's labels"
  }

  assert {
    condition = (
      jsonencode(google_container_cluster.this.monitoring_config[0].enable_components) == jsonencode(["SYSTEM_COMPONENTS"]) &&
      google_container_cluster.this.monitoring_config[0].advanced_datapath_observability_config[0].enable_metrics == true
    )
    error_message = "only the free system metrics are collected (Prometheus samples are billed)"
  }
}

# Lifting the cluster's protection must never expose the live web app.
run "web_bucket_is_never_force_destroyed" {
  command = plan

  variables {
    deletion_protection = false
  }

  assert {
    condition     = google_container_cluster.this.deletion_protection == false
    error_message = "the variable unprotects the cluster"
  }

  assert {
    condition     = aws_s3_bucket.frontend.force_destroy == false
    error_message = "Terraform can never empty the web app bucket"
  }
}

run "dns_endpoint_only" {
  command = plan

  assert {
    condition     = google_container_cluster.this.control_plane_endpoints_config[0].ip_endpoints_config[0].enabled == false
    error_message = "the IP-based control-plane endpoint is disabled (spec §4.2)"
  }

  assert {
    condition     = google_container_cluster.this.control_plane_endpoints_config[0].dns_endpoint_config[0].allow_external_traffic == true
    error_message = "the DNS-based control-plane endpoint accepts external traffic"
  }
}

run "extended_channel_is_refused" {
  command = plan

  variables {
    release_channel = "EXTENDED"
  }

  expect_failures = [var.release_channel]
}

run "network" {
  command = plan

  assert {
    condition     = google_compute_network.this.name == "cashight-v2-gke" && google_compute_network.this.auto_create_subnetworks == false
    error_message = "a dedicated custom-mode VPC"
  }

  assert {
    condition     = google_compute_subnetwork.this.ip_cidr_range == "10.20.0.0/20"
    error_message = "node range 10.20.0.0/20"
  }

  assert {
    condition = { for r in google_compute_subnetwork.this.secondary_ip_range : r.range_name => r.ip_cidr_range } == {
      pods     = "10.24.0.0/14"
      services = "10.28.0.0/20"
    }
    error_message = "secondary ranges pods 10.24.0.0/14 and services 10.28.0.0/20"
  }
}

run "project_services_never_disabled" {
  command = plan

  assert {
    condition = toset(keys(google_project_service.this)) == toset([
      "artifactregistry.googleapis.com",
      "bigquery.googleapis.com",
      "billingbudgets.googleapis.com",
      "certificatemanager.googleapis.com",
      "compute.googleapis.com",
      "container.googleapis.com",
      "iam.googleapis.com",
      "iamcredentials.googleapis.com",
      "logging.googleapis.com",
      "monitoring.googleapis.com",
      "sts.googleapis.com",
    ])
    error_message = "the eleven services including BigQuery"
  }

  assert {
    condition     = alltrue([for s in google_project_service.this : s.disable_on_destroy == false])
    error_message = "the project is shared: no service is disabled on destroy"
  }
}

run "registry" {
  command = plan

  assert {
    condition     = output.artifact_repository == "asia-southeast1-docker.pkg.dev/cashight/cashight"
    error_message = "the image repository path"
  }

  assert {
    condition = { for p in google_artifact_registry_repository.cashight.cleanup_policies : p.id => p.action } == {
      "keep-10-most-recent"           = "KEEP"
      "delete-untagged-after-14-days" = "DELETE"
    }
    error_message = "keep the 10 most recent versions; delete untagged images after 14 days"
  }
}

# ── API edge ─────────────────────────────────────────────────────────────────

run "api_certificate" {
  command = plan

  assert {
    condition     = google_certificate_manager_dns_authorization.api_main.domain == "api.cashight.nghuy.link"
    error_message = "the DNS authorization is for the API hostname"
  }

  assert {
    condition     = google_certificate_manager_certificate.api_main.managed[0].domains == tolist(["api.cashight.nghuy.link"])
    error_message = "the managed certificate covers only the API hostname"
  }

  assert {
    condition     = google_certificate_manager_certificate_map_entry.api.hostname == "api.cashight.nghuy.link" && google_certificate_manager_certificate_map.api.name == "cashight-v2-gke"
    error_message = "the certificate map serves the API hostname"
  }

  assert {
    condition = (
      aws_route53_record.cert_authorization_main.name == "_acme-challenge.api.cashight.nghuy.link" &&
      aws_route53_record.cert_authorization_main.type == "CNAME" &&
      aws_route53_record.cert_authorization_main.records == toset(["main.authorize.certificatemanager.goog."])
    )
    error_message = "the authorization CNAME comes from the DNS authorization"
  }

  assert {
    condition     = google_compute_global_address.api.name == "cashight-v2-gke-api"
    error_message = "the Gateway's static IP"
  }

  assert {
    condition = (
      google_compute_ssl_policy.api.name == "cashight-v2-gke-api" &&
      google_compute_ssl_policy.api.min_tls_version == "TLS_1_2" &&
      google_compute_ssl_policy.api.profile == "RESTRICTED"
    )
    error_message = "the API accepts TLS 1.2 or newer only"
  }
}

# ── Cross-cloud API role ─────────────────────────────────────────────────────

run "api_role_trusts_one_subject" {
  command = plan

  assert {
    condition     = aws_iam_openid_connect_provider.gke.url == "https://container.googleapis.com/v1/projects/cashight/locations/asia-southeast1/clusters/cashight-v2-gke"
    error_message = "the OIDC provider is the cluster's issuer"
  }

  assert {
    condition     = aws_iam_openid_connect_provider.gke.client_id_list == toset(["sts.amazonaws.com"])
    error_message = "the OIDC provider's only audience is STS"
  }

  # The trust document is read at apply (it depends on the new OIDC provider),
  # but a deferred data source keeps its configured blocks, so the test reads
  # those. Exact equality: one statement, one principal, two StringEquals
  # conditions. A StringLike, a wildcard or an extra condition all fail it
  # (Review Focus 1).
  assert {
    condition     = length(data.aws_iam_policy_document.api_assume_role.statement) == 1
    error_message = "one trust statement"
  }

  assert {
    condition = (
      data.aws_iam_policy_document.api_assume_role.statement[0].effect == "Allow" &&
      data.aws_iam_policy_document.api_assume_role.statement[0].actions == toset(["sts:AssumeRoleWithWebIdentity"])
    )
    error_message = "the statement allows only AssumeRoleWithWebIdentity"
  }

  assert {
    condition = [
      for p in data.aws_iam_policy_document.api_assume_role.statement[0].principals : { type = p.type, identifiers = p.identifiers }
      ] == [{
        type        = "Federated"
        identifiers = toset(["arn:aws:iam::111122223333:oidc-provider/container.googleapis.com/v1/projects/cashight/locations/asia-southeast1/clusters/cashight-v2-gke"])
    }]
    error_message = "the only principal is the cluster's OIDC provider"
  }

  assert {
    condition = toset([
      for c in data.aws_iam_policy_document.api_assume_role.statement[0].condition : { test = c.test, variable = c.variable, values = c.values }
      ]) == toset([
      {
        test     = "StringEquals"
        variable = "container.googleapis.com/v1/projects/cashight/locations/asia-southeast1/clusters/cashight-v2-gke:sub"
        values   = tolist(["system:serviceaccount:cashight:cashight-api"])
      },
      {
        test     = "StringEquals"
        variable = "container.googleapis.com/v1/projects/cashight/locations/asia-southeast1/clusters/cashight-v2-gke:aud"
        values   = tolist(["sts.amazonaws.com"])
      },
    ])
    error_message = "the role trusts exactly sub = cashight:cashight-api and aud = sts.amazonaws.com"
  }

  assert {
    condition     = aws_iam_role.api.name == "cashight-v2-gke-api"
    error_message = "role name"
  }
}

run "api_role_grants_this_stacks_data_only" {
  command = plan

  assert {
    condition     = jsondecode(aws_iam_role_policy.api.policy) == jsondecode(module.api_access.policy_json)
    error_message = "the role's policy is the shared module's document"
  }

  # Every resource is a wildcard (Cost Explorer, billing list), the account's
  # billing views, or one of the overridden cashight-gcp ARNs.
  assert {
    condition = alltrue([
      for r in flatten([
        for s in jsondecode(aws_iam_role_policy.api.policy).Statement :
        try(tolist(s.Resource), [s.Resource])
        ]) : (
        r == "*" ||
        r == "arn:aws:billing::111122223333:billingview/*" ||
        r == "arn:aws:dynamodb:ap-southeast-1:111122223333:table/cashight" ||
        startswith(r, "arn:aws:s3:::cashight-gcp-uploads-111122223333/") ||
        startswith(r, "arn:aws:s3:::cashight-statements/") ||
        startswith(r, "arn:aws:s3:::cashight-gcp-cost-exports-111122223333/")
      )
    ])
    error_message = "the API role reaches only v1's shared table and statements bucket and this stack's uploads and exports"
  }

  assert {
    condition     = !strcontains(aws_iam_role_policy.api.policy, "cashight-v2")
    error_message = "no v2 resource in the API role's policy"
  }
}

# ── Web app hosting ──────────────────────────────────────────────────────────

run "frontend_certificate_in_us_east_1" {
  command = plan

  assert {
    condition     = aws_acm_certificate.frontend_main.domain_name == "cashight.nghuy.link"
    error_message = "the web app certificate is for cashight.nghuy.link"
  }

  assert {
    condition     = aws_acm_certificate.frontend_main.region == "us-east-1"
    error_message = "CloudFront needs the certificate in us-east-1 (provider aws.us_east_1)"
  }

  assert {
    condition     = aws_acm_certificate_validation.frontend_main.region == "us-east-1"
    error_message = "the validation waits in us-east-1 too"
  }
}

run "frontend_distribution" {
  command = plan

  # Only here: an override replaces every computed attribute it does not
  # name, the certificate's region included, which the run above checks.
  override_resource {
    override_during = plan
    target          = aws_acm_certificate.frontend_main
    values          = { arn = "arn:aws:acm:us-east-1:111122223333:certificate/test" }
  }

  assert {
    condition     = aws_cloudfront_distribution.frontend.aliases == toset(["cashight.nghuy.link"])
    error_message = "the distribution's only alias is cashight.nghuy.link"
  }

  assert {
    condition     = one([for o in aws_cloudfront_distribution.frontend.origin : o.origin_access_control_id]) == "OAC-TEST"
    error_message = "one origin, through this stack's OAC"
  }

  assert {
    condition     = aws_cloudfront_distribution.frontend.default_cache_behavior[0].response_headers_policy_id == "HEADERS-TEST"
    error_message = "the security headers policy is attached"
  }

  assert {
    condition     = one([for f in aws_cloudfront_distribution.frontend.default_cache_behavior[0].function_association : f.function_arn]) == "arn:aws:cloudfront::111122223333:function/cashight-gcp-spa-router"
    error_message = "the SPA router function is attached"
  }

  assert {
    condition     = aws_cloudfront_distribution.frontend.viewer_certificate[0].acm_certificate_arn == "arn:aws:acm:us-east-1:111122223333:certificate/test"
    error_message = "the distribution uses the validated us-east-1 certificate"
  }

  assert {
    condition     = aws_cloudfront_distribution.frontend.price_class == "PriceClass_200" && aws_cloudfront_distribution.frontend.default_root_object == "index.html"
    error_message = "PriceClass_200, index.html root"
  }
}

run "frontend_security_headers" {
  command = plan

  assert {
    condition = (
      aws_cloudfront_response_headers_policy.frontend.name == "cashight-gcp-frontend-security-headers" &&
      aws_cloudfront_response_headers_policy.frontend.security_headers_config[0].strict_transport_security[0].preload == true &&
      aws_cloudfront_response_headers_policy.frontend.security_headers_config[0].strict_transport_security[0].include_subdomains == true &&
      aws_cloudfront_response_headers_policy.frontend.security_headers_config[0].frame_options[0].frame_option == "DENY" &&
      aws_cloudfront_response_headers_policy.frontend.security_headers_config[0].referrer_policy[0].referrer_policy == "strict-origin"
    )
    error_message = "HSTS with preload, DENY frames and a strict-origin referrer"
  }

  # The whole policy: a missing host breaks sign-in, uploads or CSV exports,
  # and an extra one is a place a token could be sent.
  assert {
    condition = aws_cloudfront_response_headers_policy.frontend.security_headers_config[0].content_security_policy[0].content_security_policy == join("; ", [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self' https://api.cashight.nghuy.link https://cognito-idp.ap-southeast-1.amazonaws.com https://cashight-test.auth.ap-southeast-1.amazoncognito.com https://cashight-gcp-uploads-111122223333.s3.ap-southeast-1.amazonaws.com https://cashight-gcp-cost-exports-111122223333.s3.ap-southeast-1.amazonaws.com",
      "frame-src https://cashight-test.auth.ap-southeast-1.amazoncognito.com",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "upgrade-insecure-requests",
    ])
    error_message = "the Content-Security-Policy is enforced and allows only this stack's own hosts"
  }
}

run "frontend_bucket_is_private" {
  command = plan

  assert {
    condition     = aws_s3_bucket.frontend.bucket == "cashight-gcp-frontend-111122223333"
    error_message = "bucket name"
  }

  assert {
    condition = (
      aws_s3_bucket_public_access_block.frontend.block_public_acls &&
      aws_s3_bucket_public_access_block.frontend.block_public_policy &&
      aws_s3_bucket_public_access_block.frontend.ignore_public_acls &&
      aws_s3_bucket_public_access_block.frontend.restrict_public_buckets
    )
    error_message = "all public access is blocked"
  }

  assert {
    condition     = one([for r in aws_s3_bucket_server_side_encryption_configuration.frontend.rule : one(r.apply_server_side_encryption_by_default).sse_algorithm]) == "AES256"
    error_message = "SSE is on"
  }

  assert {
    condition     = aws_s3_bucket_versioning.frontend.versioning_configuration[0].status == "Enabled"
    error_message = "versioning is on"
  }

  # Read at apply (it depends on the distribution); the configured blocks are
  # known at plan.
  assert {
    condition = [
      for st in data.aws_iam_policy_document.frontend_oac.statement : {
        sid        = st.sid
        actions    = st.actions
        resources  = st.resources
        principals = [for p in st.principals : { type = p.type, identifiers = p.identifiers }]
        conditions = [for c in st.condition : { test = c.test, variable = c.variable, values = c.values }]
      }
      if st.effect == "Allow"
      ] == [{
        sid        = "AllowCloudFrontOAC"
        actions    = toset(["s3:GetObject"])
        resources  = toset(["arn:aws:s3:::cashight-gcp-frontend-111122223333/*"])
        principals = [{ type = "Service", identifiers = toset(["cloudfront.amazonaws.com"]) }]
        conditions = [{ test = "StringEquals", variable = "aws:SourceArn", values = tolist(["arn:aws:cloudfront::111122223333:distribution/EDISTTEST"]) }]
    }]
    error_message = "the only grant is s3:GetObject to this distribution"
  }
}

# ── Sign-in client ───────────────────────────────────────────────────────────

run "dedicated_sign_in_client" {
  command = plan

  assert {
    condition     = aws_cognito_user_pool_client.gcp_spa.name == "cashight-gcp-spa" && aws_cognito_user_pool_client.gcp_spa.user_pool_id == "ap-southeast-1_TEST"
    error_message = "cashight-gcp-spa on the shared pool from v1 state"
  }

  assert {
    condition     = aws_cognito_user_pool_client.gcp_spa.generate_secret == false
    error_message = "a public PKCE client has no secret"
  }

  assert {
    condition     = aws_cognito_user_pool_client.gcp_spa.allowed_oauth_flows == toset(["code"]) && aws_cognito_user_pool_client.gcp_spa.allowed_oauth_flows_user_pool_client == true
    error_message = "authorization-code flow only"
  }

  # Copied from v1's spa client (origin/main:terraform/legacy/cognito.tf).
  assert {
    condition = (
      toset(aws_cognito_user_pool_client.gcp_spa.allowed_oauth_scopes) == toset(["openid", "email", "profile", "cashight/read", "cashight/write"]) &&
      toset(aws_cognito_user_pool_client.gcp_spa.supported_identity_providers) == toset(["COGNITO", "Google"]) &&
      toset(aws_cognito_user_pool_client.gcp_spa.explicit_auth_flows) == toset(["ALLOW_USER_SRP_AUTH"]) &&
      aws_cognito_user_pool_client.gcp_spa.prevent_user_existence_errors == "ENABLED" &&
      aws_cognito_user_pool_client.gcp_spa.enable_token_revocation == true
    )
    error_message = "scopes, identity providers and auth flows match v1's spa client"
  }

  assert {
    condition = (
      aws_cognito_user_pool_client.gcp_spa.access_token_validity == 1 &&
      aws_cognito_user_pool_client.gcp_spa.id_token_validity == 1 &&
      aws_cognito_user_pool_client.gcp_spa.refresh_token_validity == 7 &&
      aws_cognito_user_pool_client.gcp_spa.token_validity_units[0].access_token == "hours" &&
      aws_cognito_user_pool_client.gcp_spa.token_validity_units[0].id_token == "hours" &&
      aws_cognito_user_pool_client.gcp_spa.token_validity_units[0].refresh_token == "days"
    )
    error_message = "token validities match v1's spa client"
  }

  assert {
    condition = (
      aws_cognito_user_pool_client.gcp_spa.refresh_token_rotation[0].feature == "ENABLED" &&
      aws_cognito_user_pool_client.gcp_spa.refresh_token_rotation[0].retry_grace_period_seconds == 10
    )
    error_message = "refresh token rotation matches v1's spa client"
  }

  assert {
    condition     = aws_cognito_user_pool_client.gcp_spa.callback_urls == toset(["https://cashight.nghuy.link/auth/callback/"])
    error_message = "the only callback is the main web app name"
  }

  assert {
    condition     = aws_cognito_user_pool_client.gcp_spa.logout_urls == toset(["https://cashight.nghuy.link/signin/"])
    error_message = "the only logout URL is the main web app name"
  }

  assert {
    condition = alltrue([
      for u in setunion(aws_cognito_user_pool_client.gcp_spa.callback_urls, aws_cognito_user_pool_client.gcp_spa.logout_urls) :
      !strcontains(u, "localhost") && !strcontains(u, "cashight-v2")
    ])
    error_message = "no localhost or cashight-v2 redirect"
  }
}

# ── Outputs ──────────────────────────────────────────────────────────────────

run "outputs" {
  command = plan

  assert {
    condition = (
      output.app_hostname == "cashight.nghuy.link" &&
      output.api_hostname == "api.cashight.nghuy.link" &&
      output.cognito_user_pool_id == "ap-southeast-1_TEST" &&
      output.dns_live == false
    )
    error_message = "hostnames, pool pass-through and dns_live"
  }
}

run "live_cluster_is_validated" {
  command = plan

  variables {
    live_cluster = "cashight"
  }

  expect_failures = [var.live_cluster]
}

run "live_cluster_cannot_be_empty" {
  command = plan

  variables {
    live_cluster = ""
  }

  expect_failures = [var.live_cluster]
}

run "a_later_cluster_name_is_accepted" {
  command = plan

  variables {
    live_cluster = "cashight-gke-2"
  }

  assert {
    condition     = output.live_cluster == "cashight-gke-2"
    error_message = "the next migration needs a new name"
  }
}

# One approval serves every cluster, so deleting a cluster never breaks the
# live certificate's renewal.
run "lasting_certificate_approval" {
  command = plan

  assert {
    condition = (
      google_certificate_manager_dns_authorization.api.name == "cashight-gke-api" &&
      google_certificate_manager_dns_authorization.api.type == "PER_PROJECT_RECORD" &&
      google_certificate_manager_dns_authorization.api.domain == "api.cashight.nghuy.link"
    )
    error_message = "a per-project approval, so its record cannot clash with the old one's"
  }

  assert {
    condition = (
      aws_route53_record.api_authorization.name == "_acme-challenge_test.api.cashight.nghuy.link" &&
      aws_route53_record.api_authorization.type == "CNAME" &&
      aws_route53_record.api_authorization.records == toset(["lasting.authorize.certificatemanager.goog."])
    )
    error_message = "the CNAME comes from the approval"
  }

  assert {
    condition     = output.api_dns_authorization_id == "projects/cashight/locations/global/dnsAuthorizations/cashight-gke-api"
    error_message = "terraform/cluster reads the approval's ID"
  }
}

# ── CI identity: Google (Task 5) ─────────────────────────────────────────────

run "wif_accepts_only_the_release_branches" {
  command = plan

  assert {
    condition     = google_iam_workload_identity_pool_provider.cashight.attribute_condition == "assertion.repository == 'HuyNguyen260398/cashight' && assertion.ref == 'refs/heads/main'"
    error_message = "WIF accepts only this repository's main branch (main-domain plan Task 6)"
  }

  assert {
    condition     = google_iam_workload_identity_pool_provider.cashight.oidc[0].issuer_uri == "https://token.actions.githubusercontent.com"
    error_message = "the provider trusts GitHub's issuer"
  }

  assert {
    condition     = google_iam_workload_identity_pool.github.workload_identity_pool_id == "github" && google_iam_workload_identity_pool_provider.cashight.workload_identity_pool_provider_id == "cashight"
    error_message = "pool github, provider cashight"
  }
}

run "ci_service_account_bindings" {
  command = plan

  assert {
    condition     = google_service_account.ci.account_id == "cashight-v2-gke-ci"
    error_message = "CI service account name"
  }

  assert {
    condition = (
      google_service_account_iam_member.ci_workload_identity.role == "roles/iam.workloadIdentityUser" &&
      google_service_account_iam_member.ci_workload_identity.member == "principalSet://iam.googleapis.com/projects/407242879910/locations/global/workloadIdentityPools/github/attribute.repository/HuyNguyen260398/cashight"
    )
    error_message = "only this repository's principal set may impersonate the CI account (not *)"
  }

  assert {
    condition = (
      google_artifact_registry_repository_iam_member.ci_writer.role == "roles/artifactregistry.writer" &&
      google_artifact_registry_repository_iam_member.ci_writer.repository == "projects/cashight/locations/asia-southeast1/repositories/cashight" &&
      google_artifact_registry_repository_iam_member.ci_writer.member == "serviceAccount:cashight-v2-gke-ci@cashight.iam.gserviceaccount.com"
    )
    error_message = "Artifact Registry writer on the repository, not the project"
  }

  assert {
    condition = (
      google_project_iam_member.ci_cluster_viewer.role == "roles/container.clusterViewer" &&
      google_project_iam_member.ci_cluster_viewer.member == "serviceAccount:cashight-v2-gke-ci@cashight.iam.gserviceaccount.com"
    )
    error_message = "the CI account's only project-level role is container.clusterViewer, non-authoritative"
  }
}

# The account that replaces cashight-v2-gke-ci; both work until the old
# cluster is deleted.
run "release_account_bindings" {
  command = plan

  assert {
    condition     = google_service_account.release.account_id == "cashight-gke-ci"
    error_message = "release service account name"
  }

  assert {
    condition = (
      google_service_account_iam_member.release_workload_identity.role == "roles/iam.workloadIdentityUser" &&
      google_service_account_iam_member.release_workload_identity.member == "principalSet://iam.googleapis.com/projects/407242879910/locations/global/workloadIdentityPools/github/attribute.repository/HuyNguyen260398/cashight"
    )
    error_message = "only this repository's principal set may impersonate it"
  }

  assert {
    condition = (
      google_artifact_registry_repository_iam_member.release_writer.role == "roles/artifactregistry.writer" &&
      google_artifact_registry_repository_iam_member.release_writer.repository == "projects/cashight/locations/asia-southeast1/repositories/cashight" &&
      google_project_iam_member.release_cluster_viewer.role == "roles/container.clusterViewer" &&
      alltrue([for m in [google_artifact_registry_repository_iam_member.release_writer.member, google_project_iam_member.release_cluster_viewer.member] : m == "serviceAccount:cashight-gke-ci@cashight.iam.gserviceaccount.com"])
    )
    error_message = "push images to one repository and view clusters, nothing else"
  }
}

run "nodes_have_least_privilege" {
  command = plan

  assert {
    condition = (
      google_project_iam_member.node_default.role == "roles/container.defaultNodeServiceAccount" &&
      google_artifact_registry_repository_iam_member.node_reader.role == "roles/artifactregistry.reader" &&
      google_artifact_registry_repository_iam_member.node_reader.repository == "projects/cashight/locations/asia-southeast1/repositories/cashight"
    )
    error_message = "nodes write logs and metrics and read this stack's image repository, nothing else"
  }

  assert {
    condition     = google_project_iam_member_remove.node_editor.role == "roles/editor"
    error_message = "the default Compute Engine service account does not keep Editor"
  }

  assert {
    condition = alltrue([
      for m in [google_project_iam_member.node_default.member, google_artifact_registry_repository_iam_member.node_reader.member, google_project_iam_member_remove.node_editor.member] :
      m == "serviceAccount:407242879910-compute@developer.gserviceaccount.com"
    ])
    error_message = "all three name the default Compute Engine service account"
  }
}

# ── CI identity: Kubernetes (Task 5) ─────────────────────────────────────────

run "namespace_and_defaults" {
  command = plan

  assert {
    condition     = kubernetes_namespace_v1.cashight.metadata[0].name == "cashight"
    error_message = "namespace cashight"
  }

  assert {
    condition = (
      kubernetes_limit_range_v1.defaults.spec[0].limit[0].type == "Container" &&
      kubernetes_limit_range_v1.defaults.spec[0].limit[0].default_request == tomap({ cpu = "250m", memory = "256Mi" }) &&
      kubernetes_limit_range_v1.defaults.spec[0].limit[0].default == tomap({ cpu = "250m", memory = "256Mi" })
    )
    error_message = "LimitRange defaults are 250m / 256Mi"
  }
}

run "ci_rbac" {
  command = plan

  assert {
    condition = (
      kubernetes_role_binding_v1.ci_edit.metadata[0].namespace == "cashight" &&
      kubernetes_role_binding_v1.ci_edit.role_ref[0].kind == "ClusterRole" &&
      kubernetes_role_binding_v1.ci_edit.role_ref[0].name == "edit" &&
      [for s in kubernetes_role_binding_v1.ci_edit.subject : { kind = s.kind, name = s.name }] == [for a in ["cashight-v2-gke-ci", "cashight-gke-ci"] : { kind = "User", name = "${a}@cashight.iam.gserviceaccount.com" }]
    )
    error_message = "ClusterRole edit, in cashight only, for the CI service account"
  }

  assert {
    condition = [for r in kubernetes_role_v1.ci_gateway.rule : { groups = toset(r.api_groups), resources = toset(r.resources), verbs = toset(r.verbs) }] == [
      {
        groups    = toset(["gateway.networking.k8s.io"])
        resources = toset(["gateways", "httproutes"])
        verbs     = toset(["get", "list", "watch", "create", "update", "patch", "delete"])
      },
      {
        groups    = toset(["networking.gke.io"])
        resources = toset(["gcpgatewaypolicies", "healthcheckpolicies"])
        verbs     = toset(["get", "list", "watch", "create", "update", "patch", "delete"])
      },
    ]
    error_message = "the Gateway Role has exactly the two rules of Task 5"
  }

  assert {
    condition = (
      kubernetes_role_binding_v1.ci_gateway.metadata[0].namespace == "cashight" &&
      kubernetes_role_binding_v1.ci_gateway.role_ref[0].kind == "Role" &&
      kubernetes_role_binding_v1.ci_gateway.role_ref[0].name == "cashight-ci-gateway" &&
      [for s in kubernetes_role_binding_v1.ci_gateway.subject : { kind = s.kind, name = s.name }] == [for a in ["cashight-v2-gke-ci", "cashight-gke-ci"] : { kind = "User", name = "${a}@cashight.iam.gserviceaccount.com" }]
    )
    error_message = "the Gateway Role is bound to the CI service account"
  }
}

# ── CI identity: AWS (Task 5) ────────────────────────────────────────────────

run "aws_ci_role_trust" {
  command = plan

  assert {
    condition     = aws_iam_role.github_ci.name == "cashight-gke-github-ci"
    error_message = "role name"
  }

  assert {
    condition = (
      length(data.aws_iam_policy_document.github_ci_trust.statement) == 1 &&
      [for p in data.aws_iam_policy_document.github_ci_trust.statement[0].principals : { type = p.type, identifiers = p.identifiers }] == [{
        type                                                                                  = "Federated"
        identifiers                                                                           = toset(["arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com"])
      }]
    )
    error_message = "one statement; the only principal is the account's GitHub OIDC provider"
  }

  assert {
    condition = toset([
      for c in data.aws_iam_policy_document.github_ci_trust.statement[0].condition : { test = c.test, variable = c.variable, values = c.values }
      ]) == toset([
      { test = "StringEquals", variable = "token.actions.githubusercontent.com:sub", values = tolist(["repo:HuyNguyen260398/cashight:ref:refs/heads/main"]) },
      { test = "StringEquals", variable = "token.actions.githubusercontent.com:aud", values = tolist(["sts.amazonaws.com"]) },
    ])
    error_message = "the role trusts exactly the main branch of this repository"
  }
}

run "aws_ci_role_scope" {
  command = plan

  assert {
    condition     = [for s in data.aws_iam_policy_document.github_ci.statement : s.sid] == ["SpaDeploy", "SpaInvalidate", "ReadSmokeClientSecret", "DeployGkeWorkers"]
    error_message = "exactly SpaDeploy, SpaInvalidate, ReadSmokeClientSecret, DeployGkeWorkers"
  }

  assert {
    condition = alltrue([
      for a in flatten([for s in data.aws_iam_policy_document.github_ci.statement : tolist(s.actions)]) :
      !anytrue([for prefix in ["ecr:", "eks:", "dynamodb:", "sqs:"] : startswith(a, prefix)])
    ])
    error_message = "no ECR, EKS, DynamoDB or SQS actions"
  }

  assert {
    condition = { for s in data.aws_iam_policy_document.github_ci.statement : s.sid => s.resources } == {
      SpaDeploy             = toset(["arn:aws:s3:::cashight-gcp-frontend-111122223333", "arn:aws:s3:::cashight-gcp-frontend-111122223333/*"])
      SpaInvalidate         = toset(["arn:aws:cloudfront::111122223333:distribution/EDISTTEST"])
      ReadSmokeClientSecret = toset(["arn:aws:ssm:ap-southeast-1:111122223333:parameter/cashight/prod/smoke-client-secret"])
      DeployGkeWorkers = toset([
        "arn:aws:lambda:ap-southeast-1:111122223333:function:cashight-gcp-parser-worker",
        "arn:aws:lambda:ap-southeast-1:111122223333:function:cashight-gcp-parser-worker:*",
        "arn:aws:lambda:ap-southeast-1:111122223333:function:cashight-gcp-invoice-parser-worker",
        "arn:aws:lambda:ap-southeast-1:111122223333:function:cashight-gcp-invoice-parser-worker:*",
        "arn:aws:lambda:ap-southeast-1:111122223333:function:cashight-auth-guard",
        "arn:aws:lambda:ap-southeast-1:111122223333:function:cashight-auth-guard:*",
      ])
    }
    error_message = "each statement reaches only this stack's bucket, distribution, the smoke client's secret, the two cashight-gcp workers and the shared auth guard"
  }

  assert {
    condition = alltrue([
      for r in flatten([for s in data.aws_iam_policy_document.github_ci.statement : tolist(s.resources)]) :
      !strcontains(r, "cashight-v2")
    ])
    error_message = "no v2 resource in the CI role's policy"
  }
}

run "ci_outputs" {
  command = plan

  assert {
    condition     = output.ci_service_account_email == "cashight-gke-ci@cashight.iam.gserviceaccount.com"
    error_message = "the CI account the repository variable comes from"
  }
}

# ── Go-live (Task 11) ────────────────────────────────────────────────────────

run "dns_off_by_default" {
  command = plan

  assert {
    condition     = length(aws_route53_record.api) == 0 && length(aws_route53_record.app) == 0
    error_message = "no hostname record before go-live"
  }

  assert {
    condition     = length(google_monitoring_uptime_check_config.api) == 0
    error_message = "no uptime check probes a hostname that does not resolve"
  }

  assert {
    condition     = output.dns_live == false
    error_message = "dns_live output mirrors the variable"
  }

  assert {
    condition     = output.uploads_bucket == "cashight-gcp-uploads-111122223333" && output.cost_exports_bucket == "cashight-gcp-cost-exports-111122223333"
    error_message = "the two cashight-gcp buckets go-live.sh checks the CORS of, passed through from the data root"
  }
}

run "dns_live_records_and_uptime_check" {
  command = plan

  variables {
    dns_live = true
  }

  assert {
    condition     = output.dns_live == true
    error_message = "dns_live output mirrors the variable"
  }

  assert {
    condition = (
      length(aws_route53_record.api) == 1 &&
      aws_route53_record.api[0].zone_id == "ZTEST" &&
      aws_route53_record.api[0].name == "api.cashight.nghuy.link" &&
      aws_route53_record.api[0].type == "A" &&
      aws_route53_record.api[0].ttl == 60 &&
      aws_route53_record.api[0].records == toset(["203.0.113.10"]) &&
      length(aws_route53_record.api[0].alias) == 0
    )
    error_message = "the API is an A record, TTL 60, to the static IP"
  }

  assert {
    condition     = data.google_compute_global_address.live[0].name == "cashight-v2-gke-api"
    error_message = "the address is the live cluster's, by name"
  }

  assert {
    condition     = keys(aws_route53_record.app) == ["A", "AAAA"]
    error_message = "the web app has exactly an A and an AAAA alias"
  }

  assert {
    condition = alltrue([
      for type, r in aws_route53_record.app : (
        r.zone_id == "ZTEST" &&
        r.name == "cashight.nghuy.link" &&
        r.type == type &&
        length(r.alias) == 1 &&
        one(r.alias).name == "dtest.cloudfront.net" &&
        one(r.alias).zone_id == "Z2FDTNDATAQYW2" &&
        one(r.alias).evaluate_target_health == false
      )
    ])
    error_message = "both web app records alias the new distribution, without target health"
  }

  assert {
    condition     = length(google_monitoring_uptime_check_config.api) == 1
    error_message = "the uptime check exists only with dns_live"
  }

  assert {
    condition = (
      google_monitoring_uptime_check_config.api[0].display_name == "cashight-gcp-api-health" &&
      google_monitoring_uptime_check_config.api[0].period == "60s" &&
      google_monitoring_uptime_check_config.api[0].timeout == "10s" &&
      one(google_monitoring_uptime_check_config.api[0].monitored_resource).type == "uptime_url" &&
      one(google_monitoring_uptime_check_config.api[0].monitored_resource).labels == tomap({ host = "api.cashight.nghuy.link", project_id = "cashight" })
    )
    error_message = "the uptime check probes the API hostname every 60 s with a 10 s timeout"
  }

  assert {
    condition = (
      one(google_monitoring_uptime_check_config.api[0].http_check).path == "/health" &&
      one(google_monitoring_uptime_check_config.api[0].http_check).port == 443 &&
      one(google_monitoring_uptime_check_config.api[0].http_check).use_ssl == true &&
      one(google_monitoring_uptime_check_config.api[0].http_check).validate_ssl == true
    )
    error_message = "the uptime check is GET /health over validated TLS on 443"
  }
}

# ── Budget (Task 13) ─────────────────────────────────────────────────────────

override_data {
  target = data.google_project.this
  values = { number = "407242879910" }
}

run "api_record_follows_the_live_cluster" {
  command = plan

  variables {
    dns_live     = true
    live_cluster = "cashight-gke"
  }

  assert {
    condition = (
      data.google_compute_global_address.live[0].name == "cashight-gke-api" &&
      aws_route53_record.api[0].records == toset(["203.0.113.10"]) &&
      output.static_ip_address == "203.0.113.10"
    )
    error_message = "changing live_cluster moves the API's record to that cluster's address"
  }
}

run "budget_off_by_default" {
  command = plan

  assert {
    condition     = length(google_billing_budget.this) == 0
    error_message = "no budget unless enable_budget"
  }
}

run "budget_needs_a_billing_account" {
  command = plan

  variables {
    enable_budget   = true
    billing_account = ""
  }

  expect_failures = [var.billing_account]
}

run "budget_on_the_whole_project" {
  command = plan

  variables {
    enable_budget   = true
    billing_account = "000000-111111-222222"
  }

  assert {
    condition = (
      length(google_billing_budget.this) == 1 &&
      google_billing_budget.this[0].billing_account == "000000-111111-222222" &&
      google_billing_budget.this[0].display_name == "cashight-v2-gke"
    )
    error_message = "one budget on the given billing account"
  }

  assert {
    condition = (
      one(google_billing_budget.this[0].budget_filter).projects == toset(["projects/407242879910"]) &&
      one(google_billing_budget.this[0].budget_filter).credit_types_treatment == "INCLUDE_ALL_CREDITS" &&
      one(google_billing_budget.this[0].budget_filter).calendar_period == "MONTH"
    )
    error_message = "the whole project, monthly, net of credits (the free-tier credit offsets the cluster fee); no label filter, see budget.tf"
  }

  assert {
    condition = (
      one(one(google_billing_budget.this[0].amount).specified_amount).currency_code == "VND" &&
      one(one(google_billing_budget.this[0].amount).specified_amount).units == "1421000"
    )
    error_message = "1,421,000 VND (about $55; the billing account bills in VND)"
  }

  assert {
    condition = (
      [for r in google_billing_budget.this[0].threshold_rules : r.threshold_percent] == [0.5, 0.9, 1.0] &&
      alltrue([for r in google_billing_budget.this[0].threshold_rules : r.spend_basis == "CURRENT_SPEND"])
    )
    error_message = "alerts at 50, 90 and 100 % of actual spend"
  }
}

# ── API-down alert ───────────────────────────────────────────────────────────

override_resource {
  target          = google_monitoring_uptime_check_config.api
  override_during = plan
  values          = { uptime_check_id = "cashight-gcp-api-health-TEST" }
}

override_resource {
  target          = google_monitoring_notification_channel.email
  override_during = plan
  values          = { id = "projects/cashight/notificationChannels/111" }
}

run "no_alert_before_go_live" {
  command = plan

  variables {
    alert_email = "owner@example.com"
  }

  assert {
    condition     = length(google_monitoring_notification_channel.email) == 0 && length(google_monitoring_alert_policy.api_down) == 0 && length(google_monitoring_alert_policy.gke) == 0
    error_message = "no alert while there is no uptime check (dns_live false)"
  }
}

run "no_alert_without_an_address" {
  command = plan

  variables {
    dns_live = true
  }

  assert {
    condition     = length(google_monitoring_notification_channel.email) == 0 && length(google_monitoring_alert_policy.api_down) == 0 && length(google_monitoring_alert_policy.gke) == 0
    error_message = "no alert without alert_email"
  }
}

run "alert_email_is_validated" {
  command = plan

  variables {
    dns_live    = true
    alert_email = "not-an-address"
  }

  expect_failures = [var.alert_email]
}

run "api_down_alert" {
  command = plan

  variables {
    dns_live    = true
    alert_email = "owner@example.com"
  }

  assert {
    condition = (
      length(google_monitoring_notification_channel.email) == 1 &&
      google_monitoring_notification_channel.email[0].type == "email" &&
      google_monitoring_notification_channel.email[0].labels == tomap({ email_address = "owner@example.com" })
    )
    error_message = "one email channel to alert_email"
  }

  assert {
    condition = (
      length(google_monitoring_alert_policy.api_down) == 1 &&
      google_monitoring_alert_policy.api_down[0].display_name == "cashight-gcp-api-down" &&
      google_monitoring_alert_policy.api_down[0].combiner == "OR" &&
      google_monitoring_alert_policy.api_down[0].enabled == true &&
      one(google_monitoring_alert_policy.api_down[0].notification_channels) == "projects/cashight/notificationChannels/111" &&
      length(google_monitoring_alert_policy.api_down[0].conditions) == 1
    )
    error_message = "one enabled policy, notifying the email channel"
  }

  assert {
    condition = (
      strcontains(one(google_monitoring_alert_policy.api_down[0].conditions[0].condition_threshold).filter, "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\"") &&
      strcontains(one(google_monitoring_alert_policy.api_down[0].conditions[0].condition_threshold).filter, "metric.label.check_id=\"cashight-gcp-api-health-TEST\"") &&
      strcontains(one(google_monitoring_alert_policy.api_down[0].conditions[0].condition_threshold).filter, "resource.type=\"uptime_url\"")
    )
    error_message = "the condition reads this uptime check's pass/fail metric"
  }

  assert {
    condition = (
      one(google_monitoring_alert_policy.api_down[0].conditions[0].condition_threshold).comparison == "COMPARISON_GT" &&
      one(google_monitoring_alert_policy.api_down[0].conditions[0].condition_threshold).threshold_value == 1 &&
      one(google_monitoring_alert_policy.api_down[0].conditions[0].condition_threshold).duration == "60s" &&
      one(one(google_monitoring_alert_policy.api_down[0].conditions[0].condition_threshold).aggregations).alignment_period == "1200s" &&
      one(one(google_monitoring_alert_policy.api_down[0].conditions[0].condition_threshold).aggregations).per_series_aligner == "ALIGN_NEXT_OLDER" &&
      one(one(google_monitoring_alert_policy.api_down[0].conditions[0].condition_threshold).aggregations).cross_series_reducer == "REDUCE_COUNT_FALSE"
    )
    error_message = "fires when more than one checker region fails for a minute (one region's blip does not page)"
  }
}

# ── Grafana reader and GKE alerts (docs/gke.md §16) ───────────────────────

run "grafana_reader_is_read_only" {
  command = plan

  assert {
    condition = (
      google_service_account.grafana_reader.account_id == "cashight-grafana-reader" &&
      google_project_iam_member.grafana_reader.role == "roles/monitoring.viewer"
    )
    error_message = "Grafana reads metrics through its own account, with Monitoring Viewer only"
  }
}

run "gke_alerts" {
  command = plan

  variables {
    dns_live    = true
    alert_email = "owner@example.com"
  }

  assert {
    condition     = toset(keys(google_monitoring_alert_policy.gke)) == toset(["pod-restarting", "memory-high", "api-5xx"])
    error_message = "exactly the three alerts of the design"
  }

  assert {
    condition = alltrue([
      for k, p in google_monitoring_alert_policy.gke :
      one(p.notification_channels) == "projects/cashight/notificationChannels/111" &&
      p.enabled == true && p.display_name == "cashight-gcp-${k}"
    ])
    error_message = "every alert is on and emails the existing channel"
  }

  assert {
    condition = { for k, p in google_monitoring_alert_policy.gke : k => join(" | ", [
      one(p.conditions[0].condition_prometheus_query_language).query,
      one(p.conditions[0].condition_prometheus_query_language).duration,
      ]) } == {
      "pod-restarting" = "max by (pod_name) (increase(kubernetes_io:container_restart_count{cluster_name=\"cashight-v2-gke\",namespace_name=\"cashight\"}[15m])) > 2.5 | 0s"
      "memory-high"    = "max by (pod_name) (kubernetes_io:container_memory_limit_utilization{cluster_name=\"cashight-v2-gke\",namespace_name=\"cashight\",memory_type=\"non-evictable\"}) > 0.85 | 600s"
      "api-5xx"        = "sum(increase(loadbalancing_googleapis_com:https_request_count{response_code_class=\"500\"}[10m])) > 2.5 | 0s"
    }
    error_message = "3 restarts in 15 minutes, 85% memory for 10 minutes, about 3 5xx in 10 minutes"
  }
}


run "alerts_cover_every_monitored_cluster" {
  command = plan

  variables {
    dns_live           = true
    alert_email        = "owner@example.com"
    monitored_clusters = ["cashight-v2-gke", "cashight-gke"]
  }

  assert {
    condition = alltrue([
      for k in ["pod-restarting", "memory-high"] :
      strcontains(one(google_monitoring_alert_policy.gke[k].conditions[0].condition_prometheus_query_language).query, "cluster_name=~\"cashight-gke|cashight-v2-gke\"")
    ])
    error_message = "the pod alerts watch both clusters while both run"
  }
}

# ── Main-domain certificates (main-domain plan Task 8) ───────────────────────
# Issued ahead of the cutover (PR C) and served since it (PR E).

run "main_domain_certificates_served" {
  command = plan

  assert {
    condition     = aws_acm_certificate.frontend_main.domain_name == "cashight.nghuy.link" && aws_acm_certificate.frontend_main.region == "us-east-1" && aws_acm_certificate_validation.frontend_main.region == "us-east-1"
    error_message = "an ACM certificate for cashight.nghuy.link in us-east-1 (CloudFront)"
  }

  assert {
    condition     = google_certificate_manager_dns_authorization.api_main.domain == "api.cashight.nghuy.link" && google_certificate_manager_certificate.api_main.managed[0].domains == tolist(["api.cashight.nghuy.link"])
    error_message = "a Certificate Manager DNS authorization and certificate for api.cashight.nghuy.link"
  }

  assert {
    condition = (
      aws_route53_record.cert_authorization_main.name == "_acme-challenge.api.cashight.nghuy.link" &&
      aws_route53_record.cert_authorization_main.type == "CNAME" &&
      aws_route53_record.cert_authorization_main.records == toset(["main.authorize.certificatemanager.goog."])
    )
    error_message = "the main API name's authorization CNAME comes from its DNS authorization"
  }

  assert {
    condition     = google_certificate_manager_certificate_map_entry.api.hostname == "api.cashight.nghuy.link" && aws_cloudfront_distribution.frontend.aliases == toset(["cashight.nghuy.link"])
    error_message = "attached (PR E): the map and CloudFront serve the main names"
  }
}

run "billing_export_access" {
  command = plan

  assert {
    condition = (
      google_bigquery_dataset_access.api_billing_read.dataset_id == "cashight_billing_export" &&
      google_bigquery_dataset_access.api_billing_read.role == "READER" &&
      google_project_iam_member.api_bigquery_jobs.role == "roles/bigquery.jobUser"
    )
    error_message = "read one dataset, run jobs, nothing else"
  }

  assert {
    condition = alltrue([
      for m in [google_bigquery_dataset_access.api_billing_read.iam_member, google_project_iam_member.api_bigquery_jobs.member] :
      m == "principal://iam.googleapis.com/projects/407242879910/locations/global/workloadIdentityPools/cashight.svc.id.goog/subject/ns/cashight/sa/cashight-api"
    ])
    error_message = "both grants name exactly the cashight-api service account"
  }
}
