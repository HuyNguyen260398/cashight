# tests/state_and_modules.tftest.hcl
# The v1 root takes everything it shares with GKE from terraform/shared's state
# (plan Task 2). The state bucket, KMS key and their tests moved there too.
# Run with: terraform test (from the terraform/ directory)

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

run "v1_reads_shared_state" {
  command = plan

  assert {
    condition     = aws_cognito_user_pool_client.spa.user_pool_id == "ap-southeast-1_MOCK"
    error_message = "The spa client must attach to the shared pool"
  }

  assert {
    condition     = aws_lambda_function.parser_worker.environment[0].variables["TABLE_NAME"] == "cashight"
    error_message = "v1 Lambdas must use the shared table"
  }
}
