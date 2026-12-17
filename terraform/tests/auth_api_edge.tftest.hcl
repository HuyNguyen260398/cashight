# tests/auth_api_edge.tftest.hcl
# Plan-mode assertions for Task 12: Cognito SPA client, API Gateway, CloudFront edge.
# Run with: terraform test (from the terraform/ directory)

# ── Overrides: stub computed ARNs so templatefile() body is plan-time-known ──
# aws_api_gateway_rest_api.cashight.body is rendered by templatefile() using
# Lambda alias and Cognito user-pool ARNs that are unknown at plan time.
# These file-level overrides give them predictable values so strcontains()
# assertions on the rendered body can be evaluated during a plan-mode run.

# terraform/shared's outputs (plan Task 2), pinned so plans are offline-safe.
override_data {
  target = data.terraform_remote_state.shared
  values = {
    outputs = {
      table_name                  = "cashight"
      table_arn                   = "arn:aws:dynamodb:ap-southeast-1:123456789012:table/cashight"
      statements_bucket_name      = "cashight-statements"
      statements_bucket_arn       = "arn:aws:s3:::cashight-statements"
      cognito_user_pool_id        = "ap-southeast-1_MOCK"
      cognito_user_pool_arn       = "arn:aws:cognito-idp:ap-southeast-1:123456789012:userpool/ap-southeast-1_stub"
      cognito_user_pool_endpoint  = "cognito-idp.ap-southeast-1.amazonaws.com/ap-southeast-1_MOCK"
      cognito_domain              = "cashight-cashight-2026"
      cognito_dev_client_id       = "devclientmock"
      cognito_smoke_client_id     = "smokeclientmock"
      auth_guard_function_name    = "cashight-auth-guard"
      security_alerts_topic_arn   = "arn:aws:sns:ap-southeast-1:123456789012:cashight-security-alerts"
      pdf_password_parameter_name = "/cashight/prod/pdf-password"
      pdf_password_parameter_arn  = "arn:aws:ssm:ap-southeast-1:123456789012:parameter/cashight/prod/pdf-password"
      gemini_parameter_name       = "/cashight/prod/gemini-api-key"
      gemini_parameter_arn        = "arn:aws:ssm:ap-southeast-1:123456789012:parameter/cashight/prod/gemini-api-key"
      tfstate_bucket_arn          = "arn:aws:s3:::cashight-tfstate"
      tfstate_kms_key_arn         = "arn:aws:kms:ap-southeast-1:123456789012:key/mock"
      github_infra_role_arn       = "arn:aws:iam::123456789012:role/cashight-github-infra"
    }
  }
}


override_resource {
  target          = aws_api_gateway_rest_api.cashight
  override_during = plan
  values = {
    execution_arn = "arn:aws:execute-api:ap-southeast-1:123456789012:stub"
  }
}

override_resource {
  target          = aws_lambda_alias.uploads_api_live
  override_during = plan
  values = {
    arn = "arn:aws:lambda:ap-southeast-1:123456789012:function:cashight-uploads-api:live"
  }
}

override_resource {
  target          = aws_lambda_alias.upload_status_api_live
  override_during = plan
  values = {
    arn = "arn:aws:lambda:ap-southeast-1:123456789012:function:cashight-upload-status-api:live"
  }
}

override_resource {
  target          = aws_lambda_alias.statements_api_live
  override_during = plan
  values = {
    arn = "arn:aws:lambda:ap-southeast-1:123456789012:function:cashight-statements-api:live"
  }
}

override_resource {
  target          = aws_lambda_alias.dashboard_api_live
  override_during = plan
  values = {
    arn = "arn:aws:lambda:ap-southeast-1:123456789012:function:cashight-dashboard-api:live"
  }
}

override_resource {
  target          = aws_lambda_alias.summary_api_live
  override_during = plan
  values = {
    arn = "arn:aws:lambda:ap-southeast-1:123456789012:function:cashight-summary-api:live"
  }
}

override_resource {
  target          = aws_lambda_alias.session_capabilities_api_live
  override_during = plan
  values = {
    arn = "arn:aws:lambda:ap-southeast-1:123456789012:function:cashight-session-capabilities-api:live"
  }
}

override_resource {
  target          = aws_lambda_alias.cost_explorer_api_live
  override_during = plan
  values = {
    arn = "arn:aws:lambda:ap-southeast-1:123456789012:function:cashight-cost-explorer-api:live"
  }
}

override_resource {
  target          = aws_lambda_alias.aws_invoices_api_live
  override_during = plan
  values = {
    arn = "arn:aws:lambda:ap-southeast-1:123456789012:function:cashight-aws-invoices-api:live"
  }
}

override_resource {
  target          = aws_lambda_alias.aws_invoice_summary_api_live
  override_during = plan
  values = {
    arn = "arn:aws:lambda:ap-southeast-1:123456789012:function:cashight-aws-invoice-summary-api:live"
  }
}

# ── Cognito SPA client ────────────────────────────────────────────────────────

run "spa_client_has_no_secret" {
  command = plan

  assert {
    condition     = aws_cognito_user_pool_client.spa.generate_secret == false
    error_message = "SPA client must have generate_secret = false (public PKCE client)"
  }
}

run "spa_client_code_flow_only" {
  command = plan

  assert {
    condition     = contains(aws_cognito_user_pool_client.spa.allowed_oauth_flows, "code")
    error_message = "SPA client must include the authorization_code flow"
  }

  assert {
    condition     = length(aws_cognito_user_pool_client.spa.allowed_oauth_flows) == 1
    error_message = "SPA client must use code flow ONLY — no implicit or client_credentials"
  }
}

run "spa_client_token_revocation" {
  command = plan

  assert {
    condition     = aws_cognito_user_pool_client.spa.enable_token_revocation == true
    error_message = "SPA client must have token revocation enabled"
  }
}

run "spa_client_has_read_and_write_scopes" {
  command = plan

  assert {
    condition     = contains(aws_cognito_user_pool_client.spa.allowed_oauth_scopes, "cashight/read")
    error_message = "SPA client must include cashight/read scope"
  }

  assert {
    condition     = contains(aws_cognito_user_pool_client.spa.allowed_oauth_scopes, "cashight/write")
    error_message = "SPA client must include cashight/write scope"
  }
}

# The v2 parallel stack (cashight-v2.nghuy.link) signs in through this client
# (open-points answer 4). Additive: the production URLs must stay.
# SPA redirect URLs (no v2, no localhost) are asserted in
# security_hardening.tftest.hcl (spa_client_hardened).

# ── Frontend S3 (SEC-007) ─────────────────────────────────────────────────────

run "frontend_bucket_name_convention" {
  command = plan

  assert {
    condition     = startswith(aws_s3_bucket.frontend.bucket, "cashight-frontend-")
    error_message = "Frontend bucket name must start with 'cashight-frontend-'"
  }
}

run "frontend_bucket_public_access_blocked" {
  command = plan

  assert {
    condition     = aws_s3_bucket_public_access_block.frontend.block_public_acls == true
    error_message = "Frontend bucket must block public ACLs (SEC-007)"
  }

  assert {
    condition     = aws_s3_bucket_public_access_block.frontend.restrict_public_buckets == true
    error_message = "Frontend bucket must restrict public bucket access (SEC-007)"
  }
}

# ── CloudFront OAC ────────────────────────────────────────────────────────────

run "cloudfront_oac_origin_type_is_s3" {
  command = plan

  assert {
    condition     = aws_cloudfront_origin_access_control.frontend.origin_access_control_origin_type == "s3"
    error_message = "CloudFront OAC must have origin type 's3' (SEC-007)"
  }

  assert {
    condition     = aws_cloudfront_origin_access_control.frontend.signing_behavior == "always"
    error_message = "CloudFront OAC must always sign requests to S3"
  }
}

run "cloudfront_uses_https_only" {
  command = plan

  assert {
    condition     = aws_cloudfront_distribution.frontend.viewer_certificate[0].minimum_protocol_version == "TLSv1.2_2021"
    error_message = "CloudFront must enforce TLSv1.2_2021 minimum protocol version"
  }
}

# ── DNS — temporary hostname ──────────────────────────────────────────────────

run "frontend_temp_dns_hostname" {
  command = plan

  assert {
    condition     = aws_route53_record.frontend_temp.name == "next.cashight.nghuy.link"
    error_message = "Temporary DNS record must point next.cashight.nghuy.link at CloudFront (pre-cutover)"
  }
}

# ── GitHub OIDC trust ─────────────────────────────────────────────────────────

run "github_trust_allows_production_environment" {
  command = plan

  assert {
    condition     = strcontains(data.aws_iam_policy_document.github_deploy_trust.json, "environment:production")
    error_message = "GitHub deploy trust must allow 'environment:production' subject"
  }
}

run "github_trust_allows_main_branch" {
  command = plan

  assert {
    condition     = strcontains(data.aws_iam_policy_document.github_deploy_trust.json, "refs/heads/main")
    error_message = "GitHub deploy trust must allow 'refs/heads/main' subject"
  }
}

run "rest_api_routes_present" {
  command = plan
  assert {
    condition     = strcontains(aws_api_gateway_rest_api.cashight.body, "/summaries")
    error_message = "REST API must include /summaries route"
  }
  assert {
    condition     = strcontains(aws_api_gateway_rest_api.cashight.body, "/dashboard")
    error_message = "REST API must include /dashboard route"
  }
  assert {
    condition     = strcontains(aws_api_gateway_rest_api.cashight.body, "/statements")
    error_message = "REST API must include /statements route"
  }
  assert {
    condition     = strcontains(aws_api_gateway_rest_api.cashight.body, "/uploads")
    error_message = "REST API must include /uploads route"
  }
  assert {
    condition     = strcontains(aws_api_gateway_rest_api.cashight.body, "/health")
    error_message = "REST API must include /health route"
  }
  assert {
    condition     = strcontains(aws_api_gateway_rest_api.cashight.body, "CognitoAuth")
    error_message = "REST API body must reference CognitoAuth security scheme"
  }
}

run "aws_invoice_routes_have_exact_methods_scopes_and_aliases" {
  command = plan

  assert {
    condition = alltrue([
      toset(keys(yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices/uploads"])) == toset(["post", "options"]),
      toset(keys(yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices/uploads/{jobId}"])) == toset(["get", "options"]),
      toset(keys(yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices"])) == toset(["get", "options"]),
      toset(keys(yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices/{yearMonth}"])) == toset(["get", "delete", "options"]),
      toset(keys(yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices/dashboard"])) == toset(["get", "options"]),
      toset(keys(yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices/summary"])) == toset(["post", "options"]),
    ])
    error_message = "AWS invoice routes must expose only the approved methods plus OPTIONS"
  }

  assert {
    condition = alltrue([
      yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices/uploads"].post.security[0].CognitoAuth == ["cashight/write"],
      yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices/uploads/{jobId}"].get.security[0].CognitoAuth == ["cashight/read"],
      yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices"].get.security[0].CognitoAuth == ["cashight/read"],
      yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices/{yearMonth}"].get.security[0].CognitoAuth == ["cashight/read"],
      yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices/{yearMonth}"].delete.security[0].CognitoAuth == ["cashight/write"],
      yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices/dashboard"].get.security[0].CognitoAuth == ["cashight/read"],
      yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices/summary"].post.security[0].CognitoAuth == ["cashight/read"],
    ])
    error_message = "AWS invoice mutations and reads must use exact write/read scopes"
  }

  assert {
    condition = alltrue([
      for route in [
        "/aws/invoices/uploads",
        "/aws/invoices/uploads/{jobId}",
        "/aws/invoices",
        "/aws/invoices/{yearMonth}",
        "/aws/invoices/dashboard",
      ] : strcontains(jsonencode(yamldecode(aws_api_gateway_rest_api.cashight.body).paths[route]), "cashight-aws-invoices-api:live")
    ]) && strcontains(jsonencode(yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/invoices/summary"]), "cashight-aws-invoice-summary-api:live")
    error_message = "Invoice routes must use their dedicated live aliases"
  }

  assert {
    condition     = aws_lambda_permission.api_aws_invoices.source_arn == "${aws_api_gateway_rest_api.cashight.execution_arn}/*/*/aws/invoices*" && aws_lambda_permission.api_aws_invoice_summary.source_arn == "${aws_api_gateway_rest_api.cashight.execution_arn}/*/POST/aws/invoices/summary"
    error_message = "API Gateway invoke permissions must be scoped to invoice routes"
  }
}

# ── Session capabilities API ──────────────────────────────────────────────────

run "session_capabilities_lambda_is_least_privilege" {
  command = plan

  assert {
    condition     = aws_iam_role.lambda_session_capabilities_api.name == "cashight-session-capabilities-api-role"
    error_message = "Session capabilities must have a dedicated IAM role"
  }

  assert {
    condition     = length(data.aws_iam_policy_document.lambda_session_capabilities_api_permissions.statement) == 1
    error_message = "Session capabilities must have exactly one application permission statement"
  }

  assert {
    condition     = toset(one(data.aws_iam_policy_document.lambda_session_capabilities_api_permissions.statement).actions) == toset(["dynamodb:GetItem"])
    error_message = "Session capabilities must have DynamoDB GetItem only and no S3/SSM access"
  }

  assert {
    condition     = contains(one(data.aws_iam_policy_document.xray_write.statement).actions, "xray:PutTraceSegments")
    error_message = "Session capabilities must use the shared X-Ray write policy"
  }
}

run "session_capabilities_lambda_runtime" {
  command = plan

  assert {
    condition     = aws_lambda_function.session_capabilities_api.runtime == "nodejs22.x"
    error_message = "Session capabilities must run on Node.js 22"
  }

  assert {
    condition     = aws_lambda_function.session_capabilities_api.memory_size == 256
    error_message = "Session capabilities must use 256 MiB"
  }

  assert {
    condition     = aws_lambda_function.session_capabilities_api.timeout == 10
    error_message = "Session capabilities must use a 10-second timeout"
  }

  assert {
    condition     = aws_lambda_function.session_capabilities_api.tracing_config[0].mode == "Active"
    error_message = "Session capabilities must enable active tracing"
  }

  assert {
    condition     = aws_cloudwatch_log_group.lambda_session_capabilities_api.retention_in_days == 30
    error_message = "Session capabilities logs must be retained for 30 days"
  }

  assert {
    condition     = aws_lambda_alias.session_capabilities_api_live.name == "live"
    error_message = "Session capabilities must expose a live alias"
  }
}

run "session_capabilities_route_is_exact" {
  command = plan

  assert {
    condition     = strcontains(aws_api_gateway_rest_api.cashight.body, "/session/capabilities:")
    error_message = "REST API must include /session/capabilities"
  }

  assert {
    condition     = strcontains(aws_api_gateway_rest_api.cashight.body, "operationId: getSessionCapabilities")
    error_message = "Capabilities GET must use operationId getSessionCapabilities"
  }

  assert {
    condition     = strcontains(aws_api_gateway_rest_api.cashight.body, "cashight/read")
    error_message = "Capabilities GET must require cashight/read"
  }

  assert {
    condition     = aws_lambda_permission.api_session_capabilities.source_arn == "${aws_api_gateway_rest_api.cashight.execution_arn}/*/GET/session/capabilities"
    error_message = "API Gateway permission must be scoped to GET /session/capabilities"
  }
}

# ── Cost Explorer API ─────────────────────────────────────────────────────────

run "cost_explorer_routes_have_exact_methods_and_scopes" {
  command = plan

  assert {
    condition = alltrue([
      for route in [
        "/aws/cost-explorer/query",
        "/aws/cost-explorer/comparisons",
        "/aws/cost-explorer/dimensions",
        "/aws/cost-explorer/forecast",
        "/aws/cost-explorer/export",
      ] : toset(keys(yamldecode(aws_api_gateway_rest_api.cashight.body).paths[route])) == toset(["post", "options"])
    ])
    error_message = "Each Cost Explorer operation route must expose POST and OPTIONS only"
  }

  assert {
    condition     = toset(keys(yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/cost-explorer/reports"])) == toset(["get", "post", "options"])
    error_message = "Saved reports collection must expose GET, POST, and OPTIONS only"
  }

  assert {
    condition     = toset(keys(yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/cost-explorer/reports/{reportId}"])) == toset(["delete", "options"])
    error_message = "Saved report item must expose DELETE and OPTIONS only"
  }

  assert {
    condition = alltrue([
      for route in [
        "/aws/cost-explorer/query",
        "/aws/cost-explorer/comparisons",
        "/aws/cost-explorer/dimensions",
        "/aws/cost-explorer/forecast",
        "/aws/cost-explorer/export",
      ] : yamldecode(aws_api_gateway_rest_api.cashight.body).paths[route].post.security[0].CognitoAuth == ["cashight/read"]
    ])
    error_message = "Cost query routes must require cashight/read"
  }

  assert {
    condition     = yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/cost-explorer/reports"].get.security[0].CognitoAuth == ["cashight/read"] && yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/cost-explorer/reports"].post.security[0].CognitoAuth == ["cashight/write"] && yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/cost-explorer/reports/{reportId}"].delete.security[0].CognitoAuth == ["cashight/write"]
    error_message = "Saved-report reads and mutations must use exact read/write scopes"
  }
}

run "cost_explorer_routes_validate_and_share_one_alias" {
  command = plan

  assert {
    condition = alltrue([
      for route in [
        "/aws/cost-explorer/query",
        "/aws/cost-explorer/comparisons",
        "/aws/cost-explorer/dimensions",
        "/aws/cost-explorer/forecast",
        "/aws/cost-explorer/export",
      ] : yamldecode(aws_api_gateway_rest_api.cashight.body).paths[route].post["x-amazon-apigateway-request-validator"] == "all"
    ])
    error_message = "Every Cost Explorer POST route must enable API Gateway request validation"
  }

  assert {
    condition = alltrue([
      for route in [
        "/aws/cost-explorer/query",
        "/aws/cost-explorer/comparisons",
        "/aws/cost-explorer/dimensions",
        "/aws/cost-explorer/forecast",
        "/aws/cost-explorer/export",
      ] : strcontains(yamldecode(aws_api_gateway_rest_api.cashight.body).paths[route].post["x-amazon-apigateway-integration"].uri, "cashight-cost-explorer-api:live")
    ])
    error_message = "Every Cost Explorer operation must integrate with the one live Lambda alias"
  }

  assert {
    condition     = strcontains(yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/cost-explorer/reports"].get["x-amazon-apigateway-integration"].uri, "cashight-cost-explorer-api:live") && strcontains(yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/cost-explorer/reports"].post["x-amazon-apigateway-integration"].uri, "cashight-cost-explorer-api:live") && strcontains(yamldecode(aws_api_gateway_rest_api.cashight.body).paths["/aws/cost-explorer/reports/{reportId}"].delete["x-amazon-apigateway-integration"].uri, "cashight-cost-explorer-api:live")
    error_message = "Every saved-report route must integrate with the one live Lambda alias"
  }

  assert {
    condition     = aws_lambda_permission.api_cost_explorer.source_arn == "${aws_api_gateway_rest_api.cashight.execution_arn}/*/*/aws/cost-explorer/*"
    error_message = "API Gateway may invoke Cost Explorer only under /aws/cost-explorer/*"
  }

  assert {
    condition = alltrue([
      for route, methods in {
        "/aws/cost-explorer/query"              = "'POST,OPTIONS'"
        "/aws/cost-explorer/comparisons"        = "'POST,OPTIONS'"
        "/aws/cost-explorer/dimensions"         = "'POST,OPTIONS'"
        "/aws/cost-explorer/forecast"           = "'POST,OPTIONS'"
        "/aws/cost-explorer/export"             = "'POST,OPTIONS'"
        "/aws/cost-explorer/reports"            = "'GET,POST,OPTIONS'"
        "/aws/cost-explorer/reports/{reportId}" = "'DELETE,OPTIONS'"
      } : yamldecode(aws_api_gateway_rest_api.cashight.body).paths[route].options["x-amazon-apigateway-integration"].responses.default.responseParameters["method.response.header.Access-Control-Allow-Methods"] == methods &&
      yamldecode(aws_api_gateway_rest_api.cashight.body).paths[route].options["x-amazon-apigateway-integration"].responses.default.responseParameters["method.response.header.Access-Control-Allow-Origin"] == "'https://cashight-old.nghuy.link'"
    ])
    error_message = "Every Cost Explorer preflight must expose only its route methods to the production origin"
  }
}

run "legacy_flags_reach_only_compatibility_consumers" {
  command = plan

  assert {
    condition = alltrue([
      for fn in [
        aws_lambda_function.uploads_api,
        aws_lambda_function.upload_status_api,
        aws_lambda_function.statements_api,
        aws_lambda_function.dashboard_api,
        aws_lambda_function.summary_api,
        aws_lambda_function.session_capabilities_api,
        aws_lambda_function.cost_explorer_api,
      ] : fn.environment[0].variables["ENABLE_LEGACY_AUTHZ_FALLBACK"] == tostring(var.enable_legacy_authz_fallback)
    ])
    error_message = "Auth compatibility flag must reach every request-authorizing Lambda"
  }

  assert {
    condition     = !contains(keys(aws_lambda_function.parser_worker.environment[0].variables), "ENABLE_LEGACY_AUTHZ_FALLBACK")
    error_message = "Auth compatibility flag must not reach non-request-authorizing Lambdas"
  }

  assert {
    condition = alltrue([
      for fn in [
        aws_lambda_function.upload_status_api,
        aws_lambda_function.parser_worker,
        aws_lambda_function.statements_api,
        aws_lambda_function.dashboard_api,
      ] : fn.environment[0].variables["ENABLE_LEGACY_WORKSPACE_FALLBACK"] == tostring(var.enable_legacy_workspace_fallback)
    ])
    error_message = "Workspace compatibility flag must reach every legacy statement reader"
  }

  assert {
    condition     = !contains(keys(aws_lambda_function.uploads_api.environment[0].variables), "ENABLE_LEGACY_WORKSPACE_FALLBACK") && !contains(keys(aws_lambda_function.summary_api.environment[0].variables), "ENABLE_LEGACY_WORKSPACE_FALLBACK") && !contains(keys(aws_lambda_function.session_capabilities_api.environment[0].variables), "ENABLE_LEGACY_WORKSPACE_FALLBACK") && !contains(keys(aws_lambda_function.cost_explorer_api.environment[0].variables), "ENABLE_LEGACY_WORKSPACE_FALLBACK")
    error_message = "Workspace compatibility flag must not reach Lambdas without a legacy statement path"
  }
}

# ── Smoke-test machine client ────────────────────────────────────────────────


# ── v1's -old names (main-domain plan Task 7; Task 8 PR D) ──────────────────
# v1 serves only cashight-old.nghuy.link and api.cashight-old.nghuy.link
# (plus the next. staging alias); the main names belong to GKE.

run "v1_holds_only_the_old_names" {
  command = plan

  override_resource {
    target          = aws_cloudfront_distribution.frontend
    override_during = plan
    values = {
      domain_name = "d111111abcdef8.cloudfront.net"
    }
  }

  assert {
    condition     = aws_acm_certificate.frontend.domain_name == "cashight-old.nghuy.link" && contains(aws_acm_certificate.frontend.subject_alternative_names, "next.cashight.nghuy.link") && !contains(aws_acm_certificate.frontend.subject_alternative_names, "cashight.nghuy.link")
    error_message = "the CloudFront certificate covers cashight-old.nghuy.link and next.cashight.nghuy.link, not cashight.nghuy.link"
  }

  assert {
    condition     = toset(aws_cloudfront_distribution.frontend.aliases) == toset(["next.cashight.nghuy.link", "cashight-old.nghuy.link"])
    error_message = "CloudFront answers only on v1's names; cashight.nghuy.link is GKE's"
  }

  assert {
    condition     = aws_route53_record.frontend_old.name == "cashight-old.nghuy.link" && aws_route53_record.frontend_old.type == "A"
    error_message = "cashight-old.nghuy.link points at CloudFront"
  }

  assert {
    condition     = keys(aws_route53_record.frontend_old_cert_validation) == ["cashight-old.nghuy.link", "next.cashight.nghuy.link"]
    error_message = "v1 manages only its own names' ACM validation records (cashight.nghuy.link's is shared with GKE and forgotten)"
  }

  assert {
    condition     = aws_acm_certificate.api_old.domain_name == "api.cashight-old.nghuy.link" && aws_api_gateway_domain_name.api_old.domain_name == "api.cashight-old.nghuy.link"
    error_message = "API Gateway answers on api.cashight-old.nghuy.link"
  }

  assert {
    condition     = aws_route53_record.api_old.name == "api.cashight-old.nghuy.link" && aws_route53_record.api_old.type == "A"
    error_message = "api.cashight-old.nghuy.link points at the API's regional domain"
  }

  assert {
    condition = (
      toset(aws_cognito_user_pool_client.spa.callback_urls) == toset(["https://cashight-old.nghuy.link/auth/callback/", "https://d111111abcdef8.cloudfront.net/auth/callback/"]) &&
      toset(aws_cognito_user_pool_client.spa.logout_urls) == toset(["https://cashight-old.nghuy.link/signin/", "https://d111111abcdef8.cloudfront.net/signin/"])
    )
    error_message = "the spa client signs in and out only through v1's names"
  }
}

run "v1_origin_is_one_value_everywhere" {
  command = plan

  assert {
    condition = alltrue([
      for fn in [
        aws_lambda_function.session_capabilities_api,
        aws_lambda_function.cost_explorer_api,
        aws_lambda_function.uploads_api,
        aws_lambda_function.upload_status_api,
        aws_lambda_function.statements_api,
        aws_lambda_function.dashboard_api,
        aws_lambda_function.summary_api,
        aws_lambda_function.aws_invoices_api,
        aws_lambda_function.aws_invoice_summary_api,
      ] : fn.environment[0].variables["ALLOWED_ORIGIN"] == "https://cashight-old.nghuy.link"
    ])
    error_message = "every API Lambda sets ALLOWED_ORIGIN to v1's origin"
  }

  assert {
    condition     = strcontains(aws_api_gateway_rest_api.cashight.body, "- \"https://cashight-old.nghuy.link\"") && !strcontains(aws_api_gateway_rest_api.cashight.body, "'https://cashight.nghuy.link'")
    error_message = "the OpenAPI CORS origin is v1's origin"
  }

  assert {
    condition     = contains(tolist(aws_s3_bucket_cors_configuration.uploads.cors_rule)[0].allowed_origins, "https://cashight-old.nghuy.link") && !contains(tolist(aws_s3_bucket_cors_configuration.uploads.cors_rule)[0].allowed_origins, "https://cashight.nghuy.link") && tolist(aws_s3_bucket_cors_configuration.cost_exports.cors_rule)[0].allowed_origins == toset(["https://cashight-old.nghuy.link"])
    error_message = "bucket CORS allows v1's origin"
  }

  assert {
    condition     = strcontains(aws_cloudfront_response_headers_policy.frontend.security_headers_config[0].content_security_policy[0].content_security_policy, "https://api.cashight-old.nghuy.link") && !strcontains(aws_cloudfront_response_headers_policy.frontend.security_headers_config[0].content_security_policy[0].content_security_policy, "https://api.cashight.nghuy.link")
    error_message = "the CSP lets v1's web app call only v1's API name"
  }
}
