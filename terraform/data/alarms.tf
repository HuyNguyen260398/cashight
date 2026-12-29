# A PDF whose job fails three times lands in a dead-letter queue and is deleted
# there after 14 days. The alarms watch the queues and not the functions: the
# workers report a failed job to SQS without raising a Lambda error.

# Owned by terraform/shared, which also keeps the owner's email subscription.
data "aws_sns_topic" "alerts" {
  name = "cashight-security-alerts"
}

locals {
  parse_queues = {
    parse         = { queue = aws_sqs_queue.parse.name, dlq = aws_sqs_queue.parse_dlq.name }
    invoice-parse = { queue = aws_sqs_queue.invoice_parse.name, dlq = aws_sqs_queue.invoice_parse_dlq.name }
  }
}

resource "aws_cloudwatch_metric_alarm" "dlq" {
  for_each = local.parse_queues

  alarm_name          = "${each.value.dlq}-messages"
  alarm_description   = "An uploaded PDF failed three times. It is deleted from ${each.value.dlq} 14 days after it arrived there. What to do: docs/gke.md section 16."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = each.value.dlq }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching" # an idle queue sends no metrics
  alarm_actions       = [data.aws_sns_topic.alerts.arn]
}

# Three attempts, 6 minutes apart, take about 18 minutes. Anything older means
# the worker is not taking messages at all.
resource "aws_cloudwatch_metric_alarm" "queue_stuck" {
  for_each = local.parse_queues

  alarm_name          = "${each.value.queue}-stuck"
  alarm_description   = "An uploaded PDF has waited 30 minutes in ${each.value.queue}. What to do: docs/gke.md section 16."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateAgeOfOldestMessage"
  dimensions          = { QueueName = each.value.queue }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1800
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [data.aws_sns_topic.alerts.arn]
}
