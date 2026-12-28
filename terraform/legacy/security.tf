# terraform/legacy/security.tf — security alerting and IAM Access Analyzer
#
# All $0/month: 2 alarms sit inside CloudWatch's free 10 standard alarms per
# account (4 exist today, in us-east-1); SNS email is free under 1,000
# notifications a month; external-access analysis is free (the paid "unused
# access" analyzer type is not used).

# ── Alert topic ──────────────────────────────────────────────────────────────

# ── Alarms ───────────────────────────────────────────────────────────────────

# A burst of 401/403/429 suggests probing or a client stuck in a retry loop.
resource "aws_cloudwatch_metric_alarm" "api_4xx_burst" {
  alarm_name        = "${var.project_name}-api-4xx-burst"
  alarm_description = "50+ API 4XX responses in 5 minutes."
  namespace         = "AWS/ApiGateway"
  metric_name       = "4XXError"
  dimensions = {
    ApiName = aws_api_gateway_rest_api.cashight.name
    Stage   = aws_api_gateway_stage.prod.stage_name
  }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 50
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [local.shared.security_alerts_topic_arn]
  tags                = { Project = var.project_name }
}

# ── IAM Access Analyzer ──────────────────────────────────────────────────────
# Account-level and regional (ap-southeast-1). The account is shared with other
# projects; if one of them later creates its own analyzer, only one is needed.
