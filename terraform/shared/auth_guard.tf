data "archive_file" "placeholder" {
  type        = "zip"
  output_path = "${path.module}/.placeholder.zip"
  source {
    content  = "placeholder"
    filename = "index.js"
  }
}

data "aws_iam_policy_document" "lambda_assume_role" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "xray_write" {
  statement {
    sid = "XRayWrite"
    actions = [
      "xray:PutTraceSegments",
      "xray:PutTelemetryRecords",
      "xray:GetSamplingRules",
      "xray:GetSamplingTargets",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role" "lambda_auth_guard" {
  name               = "cashight-auth-guard-role"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume_role.json
  tags               = { Project = var.project_name }
}

resource "aws_iam_role_policy_attachment" "lambda_auth_guard_basic" {
  role       = aws_iam_role.lambda_auth_guard.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "lambda_auth_guard_xray" {
  name   = "xray-write"
  role   = aws_iam_role.lambda_auth_guard.id
  policy = data.aws_iam_policy_document.xray_write.json
}

data "aws_iam_policy_document" "lambda_auth_guard_permissions" {
  statement {
    sid       = "DynamoDBAccess"
    effect    = "Allow"
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"]
    resources = [aws_dynamodb_table.cashight.arn]
  }
}

resource "aws_iam_role_policy" "lambda_auth_guard_permissions" {
  name   = "permissions"
  role   = aws_iam_role.lambda_auth_guard.id
  policy = data.aws_iam_policy_document.lambda_auth_guard_permissions.json
}

resource "aws_cloudwatch_log_group" "lambda_auth_guard" {
  name              = "/aws/lambda/cashight-auth-guard"
  retention_in_days = 30
}

resource "aws_lambda_function" "auth_guard" {
  function_name    = "cashight-auth-guard"
  role             = aws_iam_role.lambda_auth_guard.arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  timeout          = 30
  memory_size      = 256
  publish          = true
  filename         = data.archive_file.placeholder.output_path
  source_code_hash = data.archive_file.placeholder.output_base64sha256

  environment {
    variables = {
      TABLE_NAME    = aws_dynamodb_table.cashight.name
      ALLOWED_EMAIL = var.allowed_email
    }
  }

  tracing_config {
    mode = "Active"
  }

  # Shared with GKE (the pool's triggers): never destroyed (spec §2).
  # Not returned by the AWS API, so unknown after import (plan Task 2). The GKE release publishes versions.
  lifecycle {
    prevent_destroy = true
    ignore_changes  = [filename, source_code_hash, publish]
  }

  depends_on = [aws_cloudwatch_log_group.lambda_auth_guard]
}

resource "aws_lambda_alias" "auth_guard_live" {
  name             = "live"
  function_name    = aws_lambda_function.auth_guard.function_name
  function_version = aws_lambda_function.auth_guard.version

  lifecycle {
    ignore_changes = [function_version]
  }
}

# Cognito may invoke auth-guard (e.g. pre-token-generation or post-authentication
# triggers). The Cognito pool ARN is known at this point.
resource "aws_lambda_permission" "cognito_auth_guard" {
  statement_id  = "AllowCognito"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.auth_guard.function_name
  qualifier     = aws_lambda_alias.auth_guard_live.name
  principal     = "cognito-idp.amazonaws.com"
  source_arn    = aws_cognito_user_pool.users.arn
}

resource "aws_sns_topic" "security_alerts" {
  name = "${var.project_name}-security-alerts"
  tags = { Project = var.project_name }
}

# Sent to the account owner. Skipped when allowed_email is unset so validate and
# plans without the variable still work. The owner must click the confirmation
# link AWS emails before any alert is delivered.
resource "aws_sns_topic_subscription" "security_alerts_email" {
  count     = var.allowed_email == "" ? 0 : 1
  topic_arn = aws_sns_topic.security_alerts.arn
  protocol  = "email"
  endpoint  = var.allowed_email

  # Not returned by the AWS API, so unknown after import (plan Task 2).
  lifecycle {
    ignore_changes = [confirmation_timeout_in_minutes, endpoint_auto_confirms]
  }
}

# auth-guard throws AccessDenied for every rejected sign-up or token issue, so
# Lambda Errors counts denied sign-ins (plus genuine crashes, also worth a look).
resource "aws_cloudwatch_metric_alarm" "auth_guard_denials" {
  alarm_name          = "${var.project_name}-auth-guard-denials"
  alarm_description   = "3+ denied sign-ins or auth-guard failures in 5 minutes."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.auth_guard.function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 3
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.security_alerts.arn]
  tags                = { Project = var.project_name }
}

resource "aws_accessanalyzer_analyzer" "account" {
  analyzer_name = "cashight-external-access"
  type          = "ACCOUNT"
  tags          = { Project = var.project_name }
}
