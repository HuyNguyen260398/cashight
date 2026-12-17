# tests/security_hardening.tftest.hcl
# Plan-mode assertions for the zero-cost security hardening
# (docs/superpowers/specs/2026-11-28-zero-cost-security-hardening-design.md):
# Cognito pool and clients, CSP, API throttling, alarms, Access Analyzer.
# Run with: terraform test (from the terraform/ directory)

# The spa client's callback list includes the CloudFront domain, which is
# unknown at plan; pin it so the URL assertions can be evaluated.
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
  target          = aws_cloudfront_distribution.frontend
  override_during = plan
  values          = { domain_name = "d111111abcdef8.cloudfront.net" }
}

# ── Cognito user pool ────────────────────────────────────────────────────────

# ── App clients ──────────────────────────────────────────────────────────────

run "spa_client_hardened" {
  command = plan

  assert {
    condition = length([
      for u in concat(
        tolist(aws_cognito_user_pool_client.spa.callback_urls),
        tolist(aws_cognito_user_pool_client.spa.logout_urls),
      ) : u if strcontains(u, "localhost") || strcontains(u, "cashight-v2")
    ]) == 0
    error_message = "Production client must not allow localhost or v2 redirects"
  }

  assert {
    condition     = contains(tolist(aws_cognito_user_pool_client.spa.callback_urls), "https://cashight-old.nghuy.link/auth/callback/")
    error_message = "Production callback must remain"
  }

  assert {
    condition     = aws_cognito_user_pool_client.spa.refresh_token_rotation[0].feature == "ENABLED"
    error_message = "Refresh token rotation must be enabled"
  }

  # AWS: rotation is incompatible with REFRESH_TOKEN_AUTH; the SPA refreshes via /oauth2/token.
  assert {
    condition = alltrue([
      for c in [aws_cognito_user_pool_client.spa] :
      !contains(tolist(c.explicit_auth_flows), "ALLOW_REFRESH_TOKEN_AUTH")
    ])
    error_message = "Clients with refresh token rotation must not allow REFRESH_TOKEN_AUTH"
  }
}

# ── Content-Security-Policy ──────────────────────────────────────────────────

run "csp_report_only" {
  command = plan

  variables {
    csp_mode = "report-only"
  }

  assert {
    condition     = length(aws_cloudfront_response_headers_policy.frontend.security_headers_config[0].content_security_policy) == 0
    error_message = "Report-only mode must not send an enforcing CSP"
  }

  assert {
    condition = anytrue([
      for h in aws_cloudfront_response_headers_policy.frontend.custom_headers_config[0].items :
      h.header == "Content-Security-Policy-Report-Only"
      && strcontains(h.value, "frame-ancestors 'none'")
      && strcontains(h.value, "https://api.cashight-old.nghuy.link")
      && strcontains(h.value, ".auth.ap-southeast-1.amazoncognito.com")
      && strcontains(h.value, "https://${aws_s3_bucket.uploads.bucket}.s3.ap-southeast-1.amazonaws.com")
      && strcontains(h.value, "https://${aws_s3_bucket.cost_exports.bucket}.s3.ap-southeast-1.amazonaws.com")
    ])
    error_message = "Report-only CSP header must carry the full policy"
  }
}

run "csp_enforced_by_default" {
  command = plan

  assert {
    condition     = strcontains(aws_cloudfront_response_headers_policy.frontend.security_headers_config[0].content_security_policy[0].content_security_policy, "object-src 'none'")
    error_message = "Enforce mode must send the CSP"
  }

  assert {
    condition     = length(aws_cloudfront_response_headers_policy.frontend.custom_headers_config) == 0
    error_message = "Enforce mode must not also send the report-only header"
  }
}

run "csp_mode_rejects_unknown_value" {
  command = plan

  variables {
    csp_mode = "off"
  }

  expect_failures = [var.csp_mode]
}

# ── API throttling ───────────────────────────────────────────────────────────

run "api_throttle_tightened" {
  command = plan

  assert {
    condition     = aws_api_gateway_method_settings.cashight.settings[0].throttling_rate_limit == 10
    error_message = "API stage rate limit must be 10 rps"
  }

  assert {
    condition     = aws_api_gateway_method_settings.cashight.settings[0].throttling_burst_limit == 20
    error_message = "API stage burst limit must be 20"
  }
}

# ── Security alerting and Access Analyzer ────────────────────────────────────

run "security_alarms" {
  command = plan

  assert {
    condition = (
      aws_cloudwatch_metric_alarm.api_4xx_burst.metric_name == "4XXError"
      && aws_cloudwatch_metric_alarm.api_4xx_burst.threshold == 50
      && aws_cloudwatch_metric_alarm.api_4xx_burst.dimensions.Stage == "prod"
    )
    error_message = "API 4XX alarm must watch 4XXError >= 50 on the prod stage"
  }

  assert {
    condition = alltrue([
      for a in [aws_cloudwatch_metric_alarm.api_4xx_burst] :
      a.treat_missing_data == "notBreaching" && a.comparison_operator == "GreaterThanOrEqualToThreshold"
    ])
    error_message = "Alarms must not breach on missing data and must use >= threshold"
  }
}

