# Read by terraform/legacy/ (the v1 app) and the GKE roots through
# terraform_remote_state "shared".
output "table_name" {
  value = aws_dynamodb_table.cashight.name
}

output "table_arn" {
  value = aws_dynamodb_table.cashight.arn
}

output "statements_bucket_name" {
  value = aws_s3_bucket.statements.bucket
}

output "statements_bucket_arn" {
  value = aws_s3_bucket.statements.arn
}

output "cognito_user_pool_id" {
  value = aws_cognito_user_pool.users.id
}

output "cognito_user_pool_arn" {
  value = aws_cognito_user_pool.users.arn
}

output "cognito_user_pool_endpoint" {
  value = aws_cognito_user_pool.users.endpoint
}

# The Hosted-UI domain prefix (cashight-cashight-2026), not the full URL.
output "cognito_domain" {
  value = aws_cognito_user_pool_domain.users.domain
}

output "cognito_dev_client_id" {
  value = aws_cognito_user_pool_client.dev.id
}

output "cognito_smoke_client_id" {
  value = aws_cognito_user_pool_client.smoke.id
}

output "auth_guard_function_name" {
  value = aws_lambda_function.auth_guard.function_name
}

output "security_alerts_topic_arn" {
  value = aws_sns_topic.security_alerts.arn
}

output "pdf_password_parameter_name" {
  value = aws_ssm_parameter.pdf_password.name
}

output "pdf_password_parameter_arn" {
  value = aws_ssm_parameter.pdf_password.arn
}

output "gemini_parameter_name" {
  value = aws_ssm_parameter.gemini_api_key.name
}

output "gemini_parameter_arn" {
  value = aws_ssm_parameter.gemini_api_key.arn
}

output "tfstate_bucket_arn" {
  value = aws_s3_bucket.tfstate.arn
}

output "tfstate_kms_key_arn" {
  value = aws_kms_key.tfstate.arn
}

output "github_infra_role_arn" {
  value       = aws_iam_role.github_infra.arn
  description = "Set as the AWS_INFRA_ROLE_ARN GitHub Actions variable."
}
