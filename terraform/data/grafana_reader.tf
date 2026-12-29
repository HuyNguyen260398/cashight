# Lets Grafana Cloud read CloudWatch metrics without a stored AWS key (its
# "Grafana Assume Role" sign-in, docs/gke.md section 16). Created only when both
# values from the data source's settings page are set.
locals {
  grafana_reader_count = var.grafana_aws_account_id != "" && var.grafana_external_id != "" ? 1 : 0
}

resource "aws_iam_role" "grafana_reader" {
  count = local.grafana_reader_count

  name        = "cashight-grafana-reader"
  description = "Grafana Cloud reads CloudWatch metrics"

  # Every Grafana Cloud customer comes from this same account. Only the external
  # ID tells ours apart, so the condition must stay.
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { AWS = "arn:aws:iam::${var.grafana_aws_account_id}:root" }
      Condition = { StringEquals = { "sts:ExternalId" = var.grafana_external_id } }
    }]
  })
}

# These two actions cannot be limited to Cashight's metrics.
resource "aws_iam_role_policy" "grafana_reader" {
  count = local.grafana_reader_count

  name = "read-metrics"
  role = aws_iam_role.grafana_reader[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["cloudwatch:GetMetricData", "cloudwatch:ListMetrics"]
      Resource = "*"
    }]
  })
}
