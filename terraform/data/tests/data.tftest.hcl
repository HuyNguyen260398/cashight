# Both providers are mocked. No cloud credentials required.
mock_provider "google" {}

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }

  mock_data "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:ap-southeast-1:111122223333:cashight-security-alerts" }
  }
}

override_data {
  target = data.aws_caller_identity.current
  values = { account_id = "111122223333" }
}

run "table_settings" {
  command = plan

  assert {
    condition = (
      aws_dynamodb_table.cashight.name == "cashight-gcp" &&
      aws_dynamodb_table.cashight.billing_mode == "PAY_PER_REQUEST" &&
      aws_dynamodb_table.cashight.hash_key == "PK" && aws_dynamodb_table.cashight.range_key == "SK" &&
      aws_dynamodb_table.cashight.deletion_protection_enabled == true &&
      one(aws_dynamodb_table.cashight.ttl).attribute_name == "expiresAtEpoch" &&
      one(aws_dynamodb_table.cashight.ttl).enabled == true &&
      one(aws_dynamodb_table.cashight.point_in_time_recovery).enabled == true &&
      one(aws_dynamodb_table.cashight.server_side_encryption).enabled == true
    )
    error_message = "table settings"
  }
}

run "bucket_names" {
  command = plan

  assert {
    condition = (
      aws_s3_bucket.statements.bucket == "cashight-gcp-statements-111122223333" &&
      aws_s3_bucket.uploads.bucket == "cashight-gcp-uploads-111122223333" &&
      aws_s3_bucket.cost_exports.bucket == "cashight-gcp-cost-exports-111122223333"
    )
    error_message = "bucket names"
  }
}

run "buckets_are_locked_down" {
  command = plan

  assert {
    condition = alltrue([
      for p in [
        aws_s3_bucket_public_access_block.statements,
        aws_s3_bucket_public_access_block.uploads,
        aws_s3_bucket_public_access_block.cost_exports,
      ] : p.block_public_acls && p.block_public_policy && p.ignore_public_acls && p.restrict_public_buckets
    ])
    error_message = "all four public-access flags must be true on every bucket"
  }

  assert {
    condition = alltrue([
      for o in [
        aws_s3_bucket_ownership_controls.statements,
        aws_s3_bucket_ownership_controls.uploads,
        aws_s3_bucket_ownership_controls.cost_exports,
      ] : one(o.rule).object_ownership == "BucketOwnerEnforced"
    ])
    error_message = "BucketOwnerEnforced ownership"
  }

  assert {
    condition = alltrue([
      for s in [
        aws_s3_bucket_server_side_encryption_configuration.statements,
        aws_s3_bucket_server_side_encryption_configuration.uploads,
        aws_s3_bucket_server_side_encryption_configuration.cost_exports,
      ] : one(one(s.rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256"
    ])
    error_message = "AES256 SSE"
  }
}

# Policy documents depend on resource ids unknown at plan time, so these
# runs apply against the mock provider.
run "tls_only_policies" {
  command = apply

  assert {
    condition = (
      one(data.aws_iam_policy_document.statements_deny_insecure_transport.statement).effect == "Deny" &&
      one(data.aws_iam_policy_document.statements_deny_insecure_transport.statement).actions == toset(["s3:*"]) &&
      one(one(data.aws_iam_policy_document.statements_deny_insecure_transport.statement).condition).variable == "aws:SecureTransport" &&
      one(one(data.aws_iam_policy_document.statements_deny_insecure_transport.statement).condition).values == tolist(["false"]) &&
      aws_s3_bucket_policy.statements.policy == data.aws_iam_policy_document.statements_deny_insecure_transport.json
    )
    error_message = "statements: bucket policy must deny aws:SecureTransport=false"
  }

  assert {
    condition = (
      one(data.aws_iam_policy_document.uploads_deny_insecure.statement).effect == "Deny" &&
      one(data.aws_iam_policy_document.uploads_deny_insecure.statement).actions == toset(["s3:*"]) &&
      one(one(data.aws_iam_policy_document.uploads_deny_insecure.statement).condition).variable == "aws:SecureTransport" &&
      one(one(data.aws_iam_policy_document.uploads_deny_insecure.statement).condition).values == tolist(["false"]) &&
      aws_s3_bucket_policy.uploads.policy == data.aws_iam_policy_document.uploads_deny_insecure.json
    )
    error_message = "uploads: bucket policy must deny aws:SecureTransport=false"
  }

  assert {
    condition = (
      one(data.aws_iam_policy_document.cost_exports_deny_insecure.statement).effect == "Deny" &&
      one(data.aws_iam_policy_document.cost_exports_deny_insecure.statement).actions == toset(["s3:*"]) &&
      one(one(data.aws_iam_policy_document.cost_exports_deny_insecure.statement).condition).variable == "aws:SecureTransport" &&
      one(one(data.aws_iam_policy_document.cost_exports_deny_insecure.statement).condition).values == tolist(["false"]) &&
      aws_s3_bucket_policy.cost_exports.policy == data.aws_iam_policy_document.cost_exports_deny_insecure.json
    )
    error_message = "cost_exports: bucket policy must deny aws:SecureTransport=false"
  }
}

run "lifecycle_and_versioning" {
  command = plan

  assert {
    condition = (
      one(aws_s3_bucket_versioning.statements.versioning_configuration).status == "Enabled" &&
      one([for r in aws_s3_bucket_lifecycle_configuration.statements.rule : r if r.id == "expire-old-versions"]).noncurrent_version_expiration[0].noncurrent_days == 90
    )
    error_message = "statements: versioning enabled, 90-day noncurrent expiry"
  }

  assert {
    condition = (
      one([for r in aws_s3_bucket_lifecycle_configuration.uploads.rule : r if r.id == "expire-uploads"]).filter[0].prefix == "uploads/" &&
      one([for r in aws_s3_bucket_lifecycle_configuration.uploads.rule : r if r.id == "expire-uploads"]).expiration[0].days == 1 &&
      one([for r in aws_s3_bucket_lifecycle_configuration.cost_exports.rule : r if r.id == "expire-cost-exports"]).filter[0].prefix == "exports/" &&
      one([for r in aws_s3_bucket_lifecycle_configuration.cost_exports.rule : r if r.id == "expire-cost-exports"]).expiration[0].days == 1
    )
    error_message = "uploads and cost exports expire after one day"
  }

  assert {
    condition = alltrue([
      for l in [
        aws_s3_bucket_lifecycle_configuration.statements,
        aws_s3_bucket_lifecycle_configuration.uploads,
        aws_s3_bucket_lifecycle_configuration.cost_exports,
      ] : one([for r in l.rule : r if r.id == "abort-incomplete-uploads"]).abort_incomplete_multipart_upload[0].days_after_initiation == 1
    ])
    error_message = "every bucket aborts incomplete multipart uploads after one day"
  }
}

run "cors_allows_only_the_gcp_origin" {
  command = plan

  assert {
    condition = (
      one(aws_s3_bucket_cors_configuration.uploads.cors_rule).allowed_origins == toset(["https://cashight.nghuy.link"]) &&
      one(aws_s3_bucket_cors_configuration.uploads.cors_rule).allowed_methods == toset(["PUT"]) &&
      one(aws_s3_bucket_cors_configuration.cost_exports.cors_rule).allowed_origins == toset(["https://cashight.nghuy.link"]) &&
      one(aws_s3_bucket_cors_configuration.cost_exports.cors_rule).allowed_methods == toset(["GET"])
    )
    error_message = "CORS origins and methods"
  }
}

run "queues" {
  command = plan

  # redrive_policy is jsonencode of the DLQ arn, unknown at plan time.
  override_resource {
    target          = aws_sqs_queue.parse_dlq
    override_during = plan
    values          = { arn = "arn:aws:sqs:ap-southeast-1:111122223333:cashight-gcp-parse-dlq" }
  }

  override_resource {
    target          = aws_sqs_queue.invoice_parse_dlq
    override_during = plan
    values          = { arn = "arn:aws:sqs:ap-southeast-1:111122223333:cashight-gcp-invoice-parse-dlq" }
  }

  assert {
    condition = (
      aws_sqs_queue.parse.name == "cashight-gcp-parse" && aws_sqs_queue.parse.visibility_timeout_seconds == 360 &&
      aws_sqs_queue.invoice_parse.name == "cashight-gcp-invoice-parse" && aws_sqs_queue.invoice_parse.visibility_timeout_seconds == 360 &&
      aws_sqs_queue.parse_dlq.name == "cashight-gcp-parse-dlq" &&
      aws_sqs_queue.invoice_parse_dlq.name == "cashight-gcp-invoice-parse-dlq" &&
      aws_sqs_queue.parse_dlq.message_retention_seconds == 1209600 &&
      aws_sqs_queue.invoice_parse_dlq.message_retention_seconds == 1209600 &&
      aws_sqs_queue.parse.sqs_managed_sse_enabled == true &&
      aws_sqs_queue.invoice_parse.sqs_managed_sse_enabled == true &&
      aws_sqs_queue.parse_dlq.sqs_managed_sse_enabled == true &&
      aws_sqs_queue.invoice_parse_dlq.sqs_managed_sse_enabled == true &&
      jsondecode(aws_sqs_queue.parse.redrive_policy).maxReceiveCount == 3 &&
      jsondecode(aws_sqs_queue.invoice_parse.redrive_policy).maxReceiveCount == 3
    )
    error_message = "queue settings"
  }

  assert {
    condition = (
      jsondecode(aws_sqs_queue.parse.redrive_policy).deadLetterTargetArn == aws_sqs_queue.parse_dlq.arn &&
      jsondecode(aws_sqs_queue.invoice_parse.redrive_policy).deadLetterTargetArn == aws_sqs_queue.invoice_parse_dlq.arn
    )
    error_message = "each queue must redrive to its own DLQ"
  }
}

run "queue_policies_allow_only_s3_send" {
  command = apply

  assert {
    condition = (
      length(data.aws_iam_policy_document.parse_queue_policy.statement) == 1 &&
      one(data.aws_iam_policy_document.parse_queue_policy.statement).effect == "Allow" &&
      one(data.aws_iam_policy_document.parse_queue_policy.statement).actions == toset(["sqs:SendMessage"]) &&
      one(one(data.aws_iam_policy_document.parse_queue_policy.statement).principals).identifiers == toset(["s3.amazonaws.com"]) &&
      one([for c in one(data.aws_iam_policy_document.parse_queue_policy.statement).condition : c if c.variable == "aws:SourceArn"]).values == tolist([aws_s3_bucket.uploads.arn]) &&
      one([for c in one(data.aws_iam_policy_document.parse_queue_policy.statement).condition : c if c.variable == "aws:SourceAccount"]).values == tolist(["111122223333"]) &&
      length(one(data.aws_iam_policy_document.parse_queue_policy.statement).condition) == 2
    )
    error_message = "parse queue policy: only s3 SendMessage from the uploads bucket and this account"
  }

  assert {
    condition = (
      length(data.aws_iam_policy_document.invoice_parse_queue_policy.statement) == 1 &&
      one(data.aws_iam_policy_document.invoice_parse_queue_policy.statement).effect == "Allow" &&
      one(data.aws_iam_policy_document.invoice_parse_queue_policy.statement).actions == toset(["sqs:SendMessage"]) &&
      one(one(data.aws_iam_policy_document.invoice_parse_queue_policy.statement).principals).identifiers == toset(["s3.amazonaws.com"]) &&
      one([for c in one(data.aws_iam_policy_document.invoice_parse_queue_policy.statement).condition : c if c.variable == "aws:SourceArn"]).values == tolist([aws_s3_bucket.uploads.arn]) &&
      one([for c in one(data.aws_iam_policy_document.invoice_parse_queue_policy.statement).condition : c if c.variable == "aws:SourceAccount"]).values == tolist(["111122223333"]) &&
      length(one(data.aws_iam_policy_document.invoice_parse_queue_policy.statement).condition) == 2
    )
    error_message = "invoice_parse queue policy: only s3 SendMessage from the uploads bucket and this account"
  }
}

run "uploads_notify_both_queues" {
  command = plan

  assert {
    condition = (
      length(aws_s3_bucket_notification.uploads.queue) == 2 &&
      contains([for q in aws_s3_bucket_notification.uploads.queue : "${q.filter_prefix}|${q.filter_suffix}"], "uploads/statements/|.pdf") &&
      contains([for q in aws_s3_bucket_notification.uploads.queue : "${q.filter_prefix}|${q.filter_suffix}"], "uploads/aws-invoices/|.pdf")
    )
    error_message = "notification filters"
  }

  assert {
    condition = (
      one([for q in aws_s3_bucket_notification.uploads.queue : q if q.filter_prefix == "uploads/statements/"]).queue_arn == aws_sqs_queue.parse.arn &&
      one([for q in aws_s3_bucket_notification.uploads.queue : q if q.filter_prefix == "uploads/aws-invoices/"]).queue_arn == aws_sqs_queue.invoice_parse.arn
    )
    error_message = "statements uploads must notify the parse queue and invoices the invoice-parse queue"
  }
}

run "billing_export_dataset" {
  command = plan

  assert {
    condition = (
      output.billing_export_dataset_id == "cashight_billing_export" &&
      google_bigquery_dataset.billing_export.dataset_id == "cashight_billing_export" &&
      google_bigquery_dataset.billing_export.location == "US" &&
      google_bigquery_dataset.billing_export.delete_contents_on_destroy == false &&
      google_bigquery_dataset.billing_export.default_table_expiration_ms == null &&
      google_bigquery_dataset.billing_export.default_partition_expiration_ms == null
    )
    error_message = "US multi-region (backfilled), never emptied, never expiring"
  }
}

# ── Queue alarms ─────────────────────────────────────────────────────────────

run "dlq_alarms" {
  command = plan

  assert {
    condition = (
      { for k, a in aws_cloudwatch_metric_alarm.dlq : a.alarm_name => a.dimensions.QueueName } == {
        "cashight-gcp-parse-dlq-messages"         = "cashight-gcp-parse-dlq"
        "cashight-gcp-invoice-parse-dlq-messages" = "cashight-gcp-invoice-parse-dlq"
      } &&
      alltrue([
        for a in values(aws_cloudwatch_metric_alarm.dlq) :
        a.namespace == "AWS/SQS" && a.metric_name == "ApproximateNumberOfMessagesVisible" &&
        a.statistic == "Maximum" && a.period == 300 && a.evaluation_periods == 1 &&
        a.threshold == 1 && a.comparison_operator == "GreaterThanOrEqualToThreshold"
      ])
    )
    error_message = "one message in either dead-letter queue raises an alarm"
  }
}

run "stuck_alarms" {
  command = plan

  assert {
    condition = (
      { for k, a in aws_cloudwatch_metric_alarm.queue_stuck : a.alarm_name => a.dimensions.QueueName } == {
        "cashight-gcp-parse-stuck"         = "cashight-gcp-parse"
        "cashight-gcp-invoice-parse-stuck" = "cashight-gcp-invoice-parse"
      } &&
      alltrue([
        for a in values(aws_cloudwatch_metric_alarm.queue_stuck) :
        a.namespace == "AWS/SQS" && a.metric_name == "ApproximateAgeOfOldestMessage" &&
        a.statistic == "Maximum" && a.period == 300 && a.evaluation_periods == 1 &&
        a.threshold == 1800 && a.comparison_operator == "GreaterThanOrEqualToThreshold"
      ])
    )
    error_message = "a message waiting 30 minutes in either parse queue raises an alarm"
  }
}

# The 20 alarms removed on 2026-08-15 had no action, so they told nobody.
run "alarms_email_and_stay_quiet" {
  command = plan

  assert {
    condition = data.aws_sns_topic.alerts.name == "cashight-security-alerts" && alltrue([
      for a in concat(values(aws_cloudwatch_metric_alarm.dlq), values(aws_cloudwatch_metric_alarm.queue_stuck)) :
      a.alarm_actions == toset(["arn:aws:sns:ap-southeast-1:111122223333:cashight-security-alerts"]) &&
      a.treat_missing_data == "notBreaching"
    ])
    error_message = "every alarm emails the owner, and a quiet queue raises none"
  }
}

# ── Grafana's read-only role ─────────────────────────────────────────────────

run "no_grafana_role_by_default" {
  command = plan

  assert {
    condition     = length(aws_iam_role.grafana_reader) == 0 && length(aws_iam_role_policy.grafana_reader) == 0 && output.grafana_reader_role_arn == null
    error_message = "without Grafana's two values there is no role"
  }
}

# A role without the external ID would let in every Grafana Cloud customer.
run "no_grafana_role_without_an_external_id" {
  command = plan

  variables {
    grafana_aws_account_id = "444455556666"
  }

  assert {
    condition     = length(aws_iam_role.grafana_reader) == 0
    error_message = "the account ID alone creates no role"
  }
}

run "grafana_role_reads_metrics_only" {
  command = plan

  variables {
    grafana_aws_account_id = "444455556666"
    grafana_external_id    = "example-external-id"
  }

  assert {
    condition = (
      aws_iam_role.grafana_reader[0].name == "cashight-grafana-reader" &&
      length(jsondecode(aws_iam_role_policy.grafana_reader[0].policy).Statement) == 1 &&
      jsondecode(aws_iam_role_policy.grafana_reader[0].policy).Statement[0].Effect == "Allow" &&
      toset(jsondecode(aws_iam_role_policy.grafana_reader[0].policy).Statement[0].Action) == toset(["cloudwatch:GetMetricData", "cloudwatch:ListMetrics"])
    )
    error_message = "Grafana may list and read metrics, and nothing else"
  }
}

run "grafana_role_needs_our_external_id" {
  command = plan

  variables {
    grafana_aws_account_id = "444455556666"
    grafana_external_id    = "example-external-id"
  }

  assert {
    condition = (
      length(jsondecode(aws_iam_role.grafana_reader[0].assume_role_policy).Statement) == 1 &&
      jsondecode(aws_iam_role.grafana_reader[0].assume_role_policy).Statement[0].Action == "sts:AssumeRole" &&
      jsondecode(aws_iam_role.grafana_reader[0].assume_role_policy).Statement[0].Principal == { AWS = "arn:aws:iam::444455556666:root" } &&
      jsondecode(aws_iam_role.grafana_reader[0].assume_role_policy).Statement[0].Condition == { StringEquals = { "sts:ExternalId" = "example-external-id" } }
    )
    error_message = "only Grafana's account, and only with our external ID"
  }
}
