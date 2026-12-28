# terraform/shared tests. Run with: terraform test (from terraform/shared/).
# Mock providers: no AWS credentials needed. Most runs are plans; the runs
# that compare computed values use apply, which is safe against mocks.

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::111122223333:role/mock" }
  }
  mock_resource "aws_lambda_function" {
    defaults = { arn = "arn:aws:lambda:ap-southeast-1:111122223333:function:cashight-auth-guard", version = "1" }
  }
  mock_resource "aws_lambda_alias" {
    defaults = { arn = "arn:aws:lambda:ap-southeast-1:111122223333:function:cashight-auth-guard:live" }
  }
  mock_resource "aws_cognito_user_pool" {
    defaults = { id = "ap-southeast-1_MOCK", arn = "arn:aws:cognito-idp:ap-southeast-1:111122223333:userpool/ap-southeast-1_MOCK" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:ap-southeast-1:111122223333:cashight-security-alerts" }
  }
  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:ap-southeast-1:111122223333:key/mock" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::mock" }
  }
  mock_resource "aws_dynamodb_table" {
    defaults = { arn = "arn:aws:dynamodb:ap-southeast-1:111122223333:table/cashight" }
  }
  mock_resource "aws_ssm_parameter" {
    defaults = { arn = "arn:aws:ssm:ap-southeast-1:111122223333:parameter/mock" }
  }
  mock_data "aws_iam_openid_connect_provider" {
    defaults = { arn = "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com" }
  }
}

# budget.tf imports the live budget, and a mock provider cannot import.
override_resource {
  target = aws_budgets_budget.account_monthly
}

run "names_are_the_live_names" {
  command = plan

  assert {
    condition = (
      aws_dynamodb_table.cashight.name == "cashight"
      && aws_s3_bucket.statements.bucket == "cashight-statements"
      && aws_s3_bucket.tfstate.bucket == "cashight-tfstate"
      && aws_kms_alias.tfstate.name == "alias/cashight-tfstate"
      && aws_cognito_user_pool.users.name == "cashight-users"
      && aws_lambda_function.auth_guard.function_name == "cashight-auth-guard"
      && aws_lambda_function.auth_guard.runtime == "nodejs22.x"
    )
    error_message = "Shared resources must keep their live names, or the imports would target new resources"
  }

  assert {
    condition     = aws_dynamodb_table.cashight.hash_key == "PK" && aws_dynamodb_table.cashight.range_key == "SK"
    error_message = "Table keys are PK/SK"
  }

  assert {
    condition = (
      aws_s3_bucket_versioning.statements.versioning_configuration[0].status == "Enabled"
      && aws_s3_bucket_public_access_block.statements.block_public_acls
      && aws_s3_bucket_public_access_block.statements.block_public_policy
      && aws_s3_bucket_public_access_block.statements.ignore_public_acls
      && aws_s3_bucket_public_access_block.statements.restrict_public_buckets
    )
    error_message = "Statements bucket must be versioned and fully private"
  }
}

run "pool_triggers_call_the_auth_guard" {
  command = apply

  assert {
    condition = (
      aws_cognito_user_pool.users.lambda_config[0].pre_sign_up == aws_lambda_alias.auth_guard_live.arn
      && aws_cognito_user_pool.users.lambda_config[0].pre_token_generation == aws_lambda_alias.auth_guard_live.arn
    )
    error_message = "Sign-up and token issue must go through the auth guard's live alias (the email allowlist)"
  }

  assert {
    condition = alltrue([for name in [
      output.table_name, output.table_arn, output.statements_bucket_name, output.statements_bucket_arn,
      output.cognito_user_pool_id, output.cognito_user_pool_arn, output.cognito_user_pool_endpoint,
      output.cognito_domain, output.cognito_dev_client_id, output.cognito_smoke_client_id,
      output.auth_guard_function_name, output.security_alerts_topic_arn,
      output.pdf_password_parameter_name, output.pdf_password_parameter_arn,
      output.gemini_parameter_name, output.gemini_parameter_arn,
      output.tfstate_bucket_arn, output.tfstate_kms_key_arn, output.github_infra_role_arn,
    ] : name != null && name != ""])
    error_message = "Every output terraform/legacy/ and the GKE roots read must be set"
  }
}

run "auth_guard_denials_alarm" {
  command = plan

  assert {
    condition = (
      aws_cloudwatch_metric_alarm.auth_guard_denials.metric_name == "Errors"
      && aws_cloudwatch_metric_alarm.auth_guard_denials.namespace == "AWS/Lambda"
      && aws_cloudwatch_metric_alarm.auth_guard_denials.threshold == 3
      && aws_cloudwatch_metric_alarm.auth_guard_denials.period == 300
      && aws_cloudwatch_metric_alarm.auth_guard_denials.dimensions.FunctionName == "cashight-auth-guard"
      && aws_cloudwatch_metric_alarm.auth_guard_denials.treat_missing_data == "notBreaching"
      && aws_cloudwatch_metric_alarm.auth_guard_denials.comparison_operator == "GreaterThanOrEqualToThreshold"
    )
    error_message = "auth-guard denial alarm must watch Lambda Errors >= 3 per 5 min"
  }
}

run "dev_client_has_no_refresh_token_auth" {
  command = plan

  assert {
    condition     = !contains(tolist(aws_cognito_user_pool_client.dev.explicit_auth_flows), "ALLOW_REFRESH_TOKEN_AUTH")
    error_message = "Clients with refresh token rotation must not allow REFRESH_TOKEN_AUTH"
  }
}

run "kms_key_exists" {
  command = plan

  assert {
    condition     = aws_kms_key.tfstate.enable_key_rotation == true
    error_message = "tfstate KMS key must have automatic rotation enabled"
  }

  assert {
    condition     = aws_kms_key.tfstate.deletion_window_in_days == 30
    error_message = "tfstate KMS key deletion window must be 30 days"
  }
}

run "tfstate_bucket_encrypted_with_kms" {
  command = plan

  assert {
    condition = alltrue([
      for rule in aws_s3_bucket_server_side_encryption_configuration.tfstate.rule :
      alltrue([
        for cfg in rule.apply_server_side_encryption_by_default :
        cfg.sse_algorithm == "aws:kms"
      ])
    ])
    error_message = "tfstate bucket must use aws:kms SSE algorithm"
  }

  assert {
    condition = alltrue([
      for rule in aws_s3_bucket_server_side_encryption_configuration.tfstate.rule :
      rule.bucket_key_enabled == true
    ])
    error_message = "tfstate bucket must have bucket-key enabled to reduce KMS costs"
  }
}

run "tfstate_bucket_public_access_blocked" {
  command = plan

  assert {
    condition     = aws_s3_bucket_public_access_block.tfstate.block_public_acls == true
    error_message = "tfstate bucket must block public ACLs"
  }

  assert {
    condition     = aws_s3_bucket_public_access_block.tfstate.restrict_public_buckets == true
    error_message = "tfstate bucket must restrict public bucket access"
  }
}

run "user_pool_hardened" {
  command = plan

  assert {
    condition     = aws_cognito_user_pool.users.mfa_configuration == "OFF"
    error_message = "User pool MFA is deliberately off"
  }

  assert {
    condition     = aws_cognito_user_pool.users.deletion_protection == "ACTIVE"
    error_message = "User pool must have deletion protection"
  }

  assert {
    condition     = aws_cognito_user_pool.users.admin_create_user_config[0].allow_admin_create_user_only == true
    error_message = "Self sign-up must be disabled"
  }
}

run "dev_client_localhost_only" {
  command = plan

  assert {
    condition     = tolist(aws_cognito_user_pool_client.dev.callback_urls) == tolist(["http://localhost:3000/auth/callback/"])
    error_message = "Dev client callback must be localhost only"
  }

  assert {
    condition     = tolist(aws_cognito_user_pool_client.dev.logout_urls) == tolist(["http://localhost:3000/signin/"])
    error_message = "Dev client logout must be localhost only"
  }

  assert {
    condition     = aws_cognito_user_pool_client.dev.generate_secret == false
    error_message = "Dev client is a public PKCE client"
  }
}

run "alert_subscription_optional" {
  command = plan

  variables {
    allowed_email = ""
  }

  assert {
    condition     = length(aws_sns_topic_subscription.security_alerts_email) == 0
    error_message = "No email subscription without an address"
  }
}

run "alert_subscription_created" {
  command = plan

  variables {
    allowed_email = "owner@example.invalid"
  }

  assert {
    condition     = length(aws_sns_topic_subscription.security_alerts_email) == 1 && aws_sns_topic_subscription.security_alerts_email[0].protocol == "email"
    error_message = "Email subscription must exist when an address is set"
  }
}

run "access_analyzer" {
  command = plan

  assert {
    condition     = aws_accessanalyzer_analyzer.account.type == "ACCOUNT" && aws_accessanalyzer_analyzer.account.analyzer_name == "cashight-external-access"
    error_message = "Account-level external access analyzer must exist"
  }
}

run "dynamodb_billing_mode" {
  command = plan

  assert {
    condition     = aws_dynamodb_table.cashight.billing_mode == "PAY_PER_REQUEST"
    error_message = "DynamoDB table must use PAY_PER_REQUEST billing — provisioned capacity not acceptable for this workload"
  }
}

run "dynamodb_pitr_enabled" {
  command = plan

  assert {
    condition = alltrue([
      for pitr in aws_dynamodb_table.cashight.point_in_time_recovery : pitr.enabled
    ])
    error_message = "DynamoDB table must have point-in-time recovery enabled for durability"
  }
}

run "dynamodb_deletion_protection" {
  command = plan

  assert {
    condition     = aws_dynamodb_table.cashight.deletion_protection_enabled == true
    error_message = "DynamoDB table must have deletion protection enabled to prevent accidental drops"
  }
}

run "dynamodb_ttl_attribute" {
  command = plan

  assert {
    condition     = aws_dynamodb_table.cashight.ttl[0].attribute_name == "expiresAtEpoch"
    error_message = "DynamoDB TTL attribute must be 'expiresAtEpoch'"
  }
}

run "dynamodb_encryption_enabled" {
  command = plan

  assert {
    condition     = aws_dynamodb_table.cashight.server_side_encryption[0].enabled == true
    error_message = "DynamoDB must have server-side encryption enabled"
  }
}

run "cognito_resource_server_exists" {
  command = plan

  assert {
    condition     = aws_cognito_resource_server.cashight.identifier == "cashight"
    error_message = "Resource server identifier must be 'cashight'"
  }

  assert {
    condition     = length(aws_cognito_resource_server.cashight.scope) == 2
    error_message = "Resource server must define exactly two scopes: read and write"
  }
}

run "google_idp_configured" {
  command = plan
  assert {
    condition     = aws_cognito_identity_provider.google.provider_type == "Google"
    error_message = "Google IdP must have provider_type 'Google'"
  }
  assert {
    condition     = aws_cognito_identity_provider.google.attribute_mapping["username"] == "sub"
    error_message = "Google IdP must map username to 'sub'"
  }
}

run "smoke_client_is_machine_only_and_scoped" {
  command = plan

  # Client credentials is not a preference here. The API demands the cashight/*
  # scopes, and Cognito attaches custom scopes only to tokens from an OAuth
  # flow — AdminInitiateAuth and SRP return aws.cognito.signin.user.admin
  # alone, which authorizeRequest rejects. Changing this flow silently breaks
  # every authenticated smoke check with a 403.
  assert {
    condition     = toset(aws_cognito_user_pool_client.smoke.allowed_oauth_flows) == toset(["client_credentials"])
    error_message = "Smoke client must use client credentials; other flows do not carry the cashight scopes"
  }

  assert {
    condition     = toset(aws_cognito_user_pool_client.smoke.allowed_oauth_scopes) == toset(["cashight/read", "cashight/write"])
    error_message = "Smoke client must hold exactly the read and write scopes the smoke checks exercise"
  }

  # Client credentials requires a secret, and the workflow reads it from the
  # pool at deploy time so no credential is stored in GitHub.
  assert {
    condition     = aws_cognito_user_pool_client.smoke.generate_secret
    error_message = "Smoke client must have a secret to use the client-credentials flow"
  }

  # The API authorises on an AUTHZ record keyed by the token's sub, which for a
  # client-credentials token is the client id. Without this record every smoke
  # request is a 403. The item body interpolates that id and so is unknown at
  # plan time; what this pins is that the record lands in the table the API
  # actually reads.
  assert {
    condition     = aws_dynamodb_table_item.smoke_authorization.table_name == aws_dynamodb_table.cashight.name
    error_message = "Smoke authorization record must be written to the table the API reads"
  }
}
# The account-wide AWS budget, moved here from the retired EKS roots. The whole
# account, so the alert covers every stack and needs no cost allocation tag.
run "account_budget_alerts_by_email" {
  command = plan

  variables {
    allowed_email = "owner@example.test"
  }

  assert {
    condition = (
      aws_budgets_budget.account_monthly.name == "cashight-account-monthly"
      && aws_budgets_budget.account_monthly.limit_amount == "50"
      && aws_budgets_budget.account_monthly.limit_unit == "USD"
      && aws_budgets_budget.account_monthly.time_unit == "MONTHLY"
      && length(aws_budgets_budget.account_monthly.cost_filter) == 0
    )
    error_message = "The live budget: $50 a month over the whole account"
  }

  assert {
    condition = toset([
      for n in aws_budgets_budget.account_monthly.notification : "${n.notification_type} ${n.threshold}"
    ]) == toset(["ACTUAL 50", "ACTUAL 80", "ACTUAL 100", "FORECASTED 100"])
    error_message = "Alerts at 50, 80 and 100 % of actual spend and 100 % of the forecast"
  }

  assert {
    condition = alltrue([
      for n in aws_budgets_budget.account_monthly.notification : n.subscriber_email_addresses == toset(["owner@example.test"])
    ])
    error_message = "Every alert goes to the owner"
  }
}
