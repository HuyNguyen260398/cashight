# One-shot adoption of the resources terraform/ used to own (it forgets them
# with removed blocks in terraform/removed.tf). Delete this file once the
# import has been applied (plan Task 3).
variable "adopt_live_resources" {
  type        = bool
  description = "Import the live resources (the one-time move). Tests set false: mock providers cannot import."
  default     = true
}

locals {
  pool  = "ap-southeast-1_ZazpeBFju"
  adopt = var.adopt_live_resources ? toset(["live"]) : toset([])
}

import {
  for_each = local.adopt
  to       = aws_dynamodb_table.cashight
  id       = "cashight"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket.statements
  id       = "cashight-statements"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket_public_access_block.statements
  id       = "cashight-statements"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket_ownership_controls.statements
  id       = "cashight-statements"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket_policy.statements
  id       = "cashight-statements"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket_versioning.statements
  id       = "cashight-statements"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket_server_side_encryption_configuration.statements
  id       = "cashight-statements"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket_lifecycle_configuration.statements
  id       = "cashight-statements"
}

import {
  for_each = local.adopt
  to       = aws_cognito_user_pool.users
  id       = local.pool
}

import {
  for_each = local.adopt
  to       = aws_cognito_user_pool_domain.users
  id       = "cashight-cashight-2026"
}

import {
  for_each = local.adopt
  to       = aws_cognito_resource_server.cashight
  id       = "${local.pool}|cashight"
}

import {
  for_each = local.adopt
  to       = aws_cognito_identity_provider.google
  id       = "${local.pool}:Google"
}

import {
  for_each = local.adopt
  to       = aws_cognito_user_pool_client.dev
  id       = "${local.pool}/f27kqrttm6qme2rjlhm5f9g9t"
}

import {
  for_each = local.adopt
  to       = aws_cognito_user_pool_client.smoke
  id       = "${local.pool}/4qubu4pgbemaq4pi843p3lk1gc"
}

import {
  for_each = local.adopt
  to       = aws_iam_role.lambda_auth_guard
  id       = "cashight-auth-guard-role"
}

import {
  for_each = local.adopt
  to       = aws_iam_role_policy_attachment.lambda_auth_guard_basic
  id       = "cashight-auth-guard-role/arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

import {
  for_each = local.adopt
  to       = aws_iam_role_policy.lambda_auth_guard_xray
  id       = "cashight-auth-guard-role:xray-write"
}

import {
  for_each = local.adopt
  to       = aws_iam_role_policy.lambda_auth_guard_permissions
  id       = "cashight-auth-guard-role:permissions"
}

import {
  for_each = local.adopt
  to       = aws_cloudwatch_log_group.lambda_auth_guard
  id       = "/aws/lambda/cashight-auth-guard"
}

import {
  for_each = local.adopt
  to       = aws_lambda_function.auth_guard
  id       = "cashight-auth-guard"
}

import {
  for_each = local.adopt
  to       = aws_lambda_alias.auth_guard_live
  id       = "cashight-auth-guard/live"
}

import {
  for_each = local.adopt
  to       = aws_lambda_permission.cognito_auth_guard
  id       = "cashight-auth-guard:live/AllowCognito"
}

import {
  for_each = local.adopt
  to       = aws_sns_topic.security_alerts
  id       = "arn:aws:sns:ap-southeast-1:010382427026:cashight-security-alerts"
}

import {
  for_each = local.adopt
  to       = aws_sns_topic_subscription.security_alerts_email[0]
  id       = "arn:aws:sns:ap-southeast-1:010382427026:cashight-security-alerts:b3ec0412-f68e-4f56-87ae-33a8bee8a637"
}

import {
  for_each = local.adopt
  to       = aws_cloudwatch_metric_alarm.auth_guard_denials
  id       = "cashight-auth-guard-denials"
}

import {
  for_each = local.adopt
  to       = aws_accessanalyzer_analyzer.account
  id       = "cashight-external-access"
}

import {
  for_each = local.adopt
  to       = aws_kms_key.tfstate
  id       = "85480863-4c60-4a2b-a4c0-999c3be99a74"
}

import {
  for_each = local.adopt
  to       = aws_kms_alias.tfstate
  id       = "alias/cashight-tfstate"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket.tfstate
  id       = "cashight-tfstate"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket_versioning.tfstate
  id       = "cashight-tfstate"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket_public_access_block.tfstate
  id       = "cashight-tfstate"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket_ownership_controls.tfstate
  id       = "cashight-tfstate"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket_server_side_encryption_configuration.tfstate
  id       = "cashight-tfstate"
}

import {
  for_each = local.adopt
  to       = aws_s3_bucket_policy.tfstate
  id       = "cashight-tfstate"
}

import {
  for_each = local.adopt
  to       = aws_iam_role.github_infra
  id       = "cashight-github-infra"
}

import {
  for_each = local.adopt
  to       = aws_iam_role_policy_attachment.github_infra_admin
  id       = "cashight-github-infra/arn:aws:iam::aws:policy/AdministratorAccess"
}

import {
  for_each = local.adopt
  to       = aws_ssm_parameter.pdf_password
  id       = "/cashight/prod/pdf-password"
}

import {
  for_each = local.adopt
  to       = aws_ssm_parameter.gemini_api_key
  id       = "/cashight/prod/gemini-api-key"
}

import {
  for_each = local.adopt
  to       = aws_dynamodb_table_item.smoke_authorization
  id       = "cashight,AUTHZ#4qubu4pgbemaq4pi843p3lk1gc,PROFILE"
}
