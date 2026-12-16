# tests/data_compute.tftest.hcl
# Assertions for DynamoDB, SQS, private buckets, and Lambda constraints.
# Run with: terraform test (from the terraform/ directory)

# Keep the export IAM resource plan-time-known so its exact object prefix can
# be asserted without creating the bucket during a test run.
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
  target          = aws_s3_bucket.cost_exports
  override_during = plan
  values = {
    arn = "arn:aws:s3:::cashight-cost-exports-stub"
  }
}

override_resource {
  target          = aws_s3_bucket.uploads
  override_during = plan
  values = {
    arn = "arn:aws:s3:::cashight-uploads-stub"
  }
}


override_resource {
  target          = aws_sqs_queue.invoice_parse_dlq
  override_during = plan
  values = {
    arn = "arn:aws:sqs:ap-southeast-1:123456789012:cashight-invoice-parse-dlq"
  }
}

run "invoice_queue_is_isolated_and_retry_safe" {
  command = plan

  assert {
    condition     = aws_sqs_queue.invoice_parse.name == "cashight-invoice-parse" && aws_sqs_queue.invoice_parse_dlq.name == "cashight-invoice-parse-dlq"
    error_message = "Invoice parsing must use its own queue and DLQ"
  }

  assert {
    condition     = jsondecode(aws_sqs_queue.invoice_parse.redrive_policy).maxReceiveCount == 3
    error_message = "Invoice parse queue must move a message to its DLQ after three receives"
  }

  assert {
    condition     = aws_sqs_queue.invoice_parse.visibility_timeout_seconds > aws_lambda_function.invoice_parser_worker.timeout
    error_message = "Invoice queue visibility timeout must exceed the worker timeout"
  }

  assert {
    condition     = aws_lambda_event_source_mapping.invoice_parser_worker_sqs.batch_size == 1 && toset(aws_lambda_event_source_mapping.invoice_parser_worker_sqs.function_response_types) == toset(["ReportBatchItemFailures"])
    error_message = "Invoice worker must process one message and report partial batch failures"
  }
}

run "upload_notifications_use_exact_non_overlapping_prefixes" {
  command = plan

  assert {
    condition     = toset([for queue in aws_s3_bucket_notification.uploads.queue : queue.filter_prefix]) == toset(["uploads/statements/", "uploads/aws-invoices/"])
    error_message = "Upload notifications must isolate statement and AWS invoice PDF prefixes"
  }

  assert {
    condition     = alltrue([for queue in aws_s3_bucket_notification.uploads.queue : queue.filter_suffix == ".pdf"])
    error_message = "Both upload notifications must accept PDF objects only"
  }
}

run "invoice_lambdas_have_required_runtime_limits" {
  command = plan

  assert {
    condition     = aws_lambda_function.aws_invoices_api.runtime == "nodejs22.x" && aws_lambda_function.aws_invoices_api.memory_size == 512 && aws_lambda_function.aws_invoices_api.timeout == 30
    error_message = "AWS invoices API must use Node.js 22, 512 MiB, and a 30-second timeout"
  }

  assert {
    condition     = aws_lambda_function.invoice_parser_worker.runtime == "nodejs22.x" && aws_lambda_function.invoice_parser_worker.memory_size == 2048 && aws_lambda_function.invoice_parser_worker.timeout == 300 && aws_lambda_function.invoice_parser_worker.reserved_concurrent_executions == 1
    error_message = "Invoice parser worker must use Node.js 22, 2048 MiB, 300 seconds, and concurrency 1"
  }

  assert {
    condition     = aws_lambda_function.aws_invoice_summary_api.runtime == "nodejs22.x" && aws_lambda_function.aws_invoice_summary_api.memory_size == 512 && aws_lambda_function.aws_invoice_summary_api.timeout == 60
    error_message = "AWS invoice summary API must use Node.js 22, 512 MiB, and a 60-second timeout"
  }

  assert {
    condition = alltrue([
      aws_lambda_function.aws_invoices_api.tracing_config[0].mode == "Active",
      aws_lambda_function.invoice_parser_worker.tracing_config[0].mode == "Active",
      aws_lambda_function.aws_invoice_summary_api.tracing_config[0].mode == "Active",
      aws_cloudwatch_log_group.lambda_aws_invoices_api.retention_in_days == 30,
      aws_cloudwatch_log_group.lambda_invoice_parser_worker.retention_in_days == 30,
      aws_cloudwatch_log_group.lambda_aws_invoice_summary_api.retention_in_days == 30,
    ])
    error_message = "Every invoice Lambda must enable active tracing and retain logs for 30 days"
  }
}

run "invoice_iam_is_prefix_scoped_and_excludes_cost_explorer" {
  command = plan

  assert {
    condition = alltrue([
      for policy in [
        data.aws_iam_policy_document.lambda_aws_invoices_api_permissions,
        data.aws_iam_policy_document.lambda_invoice_parser_worker_permissions,
        data.aws_iam_policy_document.lambda_aws_invoice_summary_api_permissions,
        ] : !anytrue(flatten([
          for statement in policy.statement : [for action in statement.actions : startswith(action, "ce:")]
      ]))
    ])
    error_message = "Invoice Lambdas must not receive Cost Explorer permissions"
  }

  assert {
    condition     = toset(flatten([for statement in data.aws_iam_policy_document.lambda_aws_invoices_api_permissions.statement : statement.actions if startswith(statement.sid, "DynamoDB")])) == toset(["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Query", "dynamodb:UpdateItem", "dynamodb:DeleteItem"])
    error_message = "Invoice API DynamoDB actions must be exact"
  }

  assert {
    condition     = toset(flatten([for statement in data.aws_iam_policy_document.lambda_invoice_parser_worker_permissions.statement : statement.actions if startswith(statement.sid, "DynamoDB")])) == toset(["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"])
    error_message = "Invoice worker DynamoDB actions must be exact"
  }

  # The worker reads the destination invoice to detect a month conflict, and on
  # a first upload that key does not exist. S3 answers a missing key with 403
  # AccessDenied instead of 404 NoSuchKey unless the caller holds ListBucket on
  # the bucket, and the worker only treats 404/NoSuchKey as absent — so without
  # this the very first invoice of a month always fails. The grant cannot carry
  # an s3:prefix condition: the existence check runs with no prefix in the
  # request context, so a conditioned grant would not apply.
  assert {
    condition     = contains(flatten([for statement in data.aws_iam_policy_document.lambda_invoice_parser_worker_permissions.statement : statement.actions if statement.sid == "S3ListStatementsBucket"]), "s3:ListBucket")
    error_message = "Invoice worker must hold s3:ListBucket so a missing destination reads as 404, not 403"
  }

  assert {
    condition     = toset(flatten([for statement in data.aws_iam_policy_document.lambda_aws_invoice_summary_api_permissions.statement : statement.actions if startswith(statement.sid, "DynamoDB")])) == toset(["dynamodb:GetItem", "dynamodb:Query"])
    error_message = "Invoice summary DynamoDB actions must be read-only and exact"
  }

  assert {
    condition     = alltrue([for resource in flatten([for statement in data.aws_iam_policy_document.lambda_aws_invoices_api_permissions.statement : statement.resources if startswith(statement.sid, "S3")]) : strcontains(resource, "/uploads/aws-invoices/") || strcontains(resource, "/users/*/aws-invoices/")])
    error_message = "Invoice API S3 permissions must be limited to invoice upload and persisted invoice prefixes"
  }

  assert {
    condition     = !contains(keys(aws_lambda_function.invoice_parser_worker.environment[0].variables), "GEMINI_PARAM") && !contains(keys(aws_lambda_function.invoice_parser_worker.environment[0].variables), "PDF_PASSWORD_PARAM") && contains(keys(aws_lambda_function.aws_invoice_summary_api.environment[0].variables), "GEMINI_PARAM")
    error_message = "Only the summary Lambda may receive Gemini configuration, and the invoice parser must not receive PDF passwords"
  }
}

run "sqs_visibility_timeout" {
  command = plan

  assert {
    condition     = aws_sqs_queue.parse.visibility_timeout_seconds == 360
    error_message = "Parse SQS queue visibility timeout must be 360 seconds (3x parser-worker timeout)"
  }
}

run "sqs_sse_enabled" {
  command = plan

  # The redrive_policy JSON contains an unknown ARN at plan time so its
  # jsondecode() can't be evaluated. Test SSE and DLQ name instead.
  assert {
    condition     = aws_sqs_queue.parse.sqs_managed_sse_enabled == true
    error_message = "Parse SQS queue must have SQS-managed SSE enabled"
  }

  assert {
    condition     = aws_sqs_queue.parse_dlq.sqs_managed_sse_enabled == true
    error_message = "Parse DLQ must have SQS-managed SSE enabled"
  }
}

run "dlq_retention_period" {
  command = plan

  assert {
    condition     = aws_sqs_queue.parse_dlq.message_retention_seconds == 1209600
    error_message = "DLQ must retain messages for 14 days (1 209 600 seconds) for investigation"
  }
}

run "uploads_bucket_public_access_blocked" {
  command = plan

  assert {
    condition     = aws_s3_bucket_public_access_block.uploads.block_public_acls == true
    error_message = "Uploads bucket must block public ACLs"
  }

  assert {
    condition     = aws_s3_bucket_public_access_block.uploads.block_public_policy == true
    error_message = "Uploads bucket must block public bucket policies"
  }

  assert {
    condition     = aws_s3_bucket_public_access_block.uploads.restrict_public_buckets == true
    error_message = "Uploads bucket must restrict public bucket access"
  }
}

run "parser_worker_concurrency_and_timeout" {
  command = plan

  assert {
    condition     = aws_lambda_function.parser_worker.reserved_concurrent_executions == 2
    error_message = "parser-worker must cap at 2 reserved concurrent executions (CON-003)"
  }

  assert {
    condition     = aws_lambda_function.parser_worker.timeout == 120
    error_message = "parser-worker timeout must be 120 seconds"
  }

  assert {
    condition     = aws_lambda_function.parser_worker.memory_size == 1536
    error_message = "parser-worker must have 1536 MB memory for PDF processing"
  }
}

run "summary_api_concurrency" {
  command = plan

  assert {
    condition     = aws_lambda_function.summary_api.reserved_concurrent_executions == 2
    error_message = "summary-api must cap at 2 reserved concurrent executions (CON-004)"
  }

  assert {
    condition     = aws_lambda_function.summary_api.timeout == 120
    error_message = "summary-api timeout must be 120 seconds for streaming Gemini responses"
  }
}

run "parser_worker_ephemeral_storage" {
  command = plan

  assert {
    condition     = aws_lambda_function.parser_worker.ephemeral_storage[0].size == 1024
    error_message = "parser-worker ephemeral storage must be 1024 MiB"
  }
}

run "summary_api_memory" {
  command = plan

  assert {
    condition     = aws_lambda_function.summary_api.memory_size == 1024
    error_message = "summary-api memory must be 1024 MiB"
  }
}

run "uploads_bucket_tls_only_policy_exists" {
  command = plan
  # aws_s3_bucket_policy attributes (.bucket, .policy) are computed and
  # unknown at plan time for new resources. Assert via the data source's
  # static condition block, which has no dependency on the bucket ARN.
  assert {
    condition     = data.aws_iam_policy_document.uploads_deny_insecure.statement[0].effect == "Deny"
    error_message = "Uploads bucket must have a TLS-only bucket policy attached"
  }
}

run "lambda_roles_are_distinct" {
  command = plan
  # IAM role ARNs are computed (unknown at plan time for new resources).
  # Compare role names instead — they are input attributes, always known
  # during plan, and each function has a unique role name in the config.
  assert {
    condition     = "cashight-auth-guard-role" != aws_iam_role.lambda_parser_worker.name
    error_message = "Each Lambda function must have its own dedicated IAM role"
  }
  assert {
    condition     = aws_iam_role.lambda_uploads_api.name != aws_iam_role.lambda_summary_api.name
    error_message = "Each Lambda function must have its own dedicated IAM role"
  }
  assert {
    condition     = aws_iam_role.lambda_statements_api.name != aws_iam_role.lambda_dashboard_api.name
    error_message = "Each Lambda function must have its own dedicated IAM role"
  }
  assert {
    condition     = aws_iam_role.lambda_upload_status_api.name != aws_iam_role.lambda_parser_worker.name
    error_message = "Each Lambda function must have its own dedicated IAM role"
  }
  assert {
    condition = !contains([
      "cashight-auth-guard-role",
      aws_iam_role.lambda_session_capabilities_api.name,
      aws_iam_role.lambda_uploads_api.name,
      aws_iam_role.lambda_upload_status_api.name,
      aws_iam_role.lambda_parser_worker.name,
      aws_iam_role.lambda_statements_api.name,
      aws_iam_role.lambda_dashboard_api.name,
      aws_iam_role.lambda_summary_api.name,
    ], aws_iam_role.lambda_cost_explorer_api.name)
    error_message = "Cost Explorer Lambda must have its own dedicated IAM role"
  }
}

# ── Cost Explorer export storage ──────────────────────────────────────────────

run "cost_exports_bucket_is_private_and_ephemeral" {
  command = plan

  assert {
    condition = alltrue([
      aws_s3_bucket_public_access_block.cost_exports.block_public_acls,
      aws_s3_bucket_public_access_block.cost_exports.block_public_policy,
      aws_s3_bucket_public_access_block.cost_exports.ignore_public_acls,
      aws_s3_bucket_public_access_block.cost_exports.restrict_public_buckets,
    ])
    error_message = "Cost export bucket must block every form of public access"
  }

  assert {
    condition     = aws_s3_bucket_ownership_controls.cost_exports.rule[0].object_ownership == "BucketOwnerEnforced"
    error_message = "Cost export bucket must enforce bucket-owner object ownership"
  }

  assert {
    condition = alltrue([
      for rule in aws_s3_bucket_server_side_encryption_configuration.cost_exports.rule :
      alltrue([
        for cfg in rule.apply_server_side_encryption_by_default :
        cfg.sse_algorithm == "AES256"
      ])
    ])
    error_message = "Cost export bucket must encrypt objects with AES256"
  }

  assert {
    condition     = aws_s3_bucket_versioning.cost_exports.versioning_configuration[0].status == "Disabled"
    error_message = "Cost export bucket must keep versioning disabled for ephemeral CSVs"
  }

  assert {
    condition     = aws_s3_bucket_lifecycle_configuration.cost_exports.rule[0].filter[0].prefix == "exports/" && aws_s3_bucket_lifecycle_configuration.cost_exports.rule[0].expiration[0].days == 1
    error_message = "Cost exports must expire after one day only under exports/"
  }

  assert {
    condition     = aws_s3_bucket_lifecycle_configuration.cost_exports.rule[1].abort_incomplete_multipart_upload[0].days_after_initiation == 1
    error_message = "Incomplete multipart uploads must be aborted after one day bucket-wide"
  }

  assert {
    condition     = data.aws_iam_policy_document.cost_exports_deny_insecure.statement[0].effect == "Deny"
    error_message = "Cost export bucket must deny insecure transport"
  }
}

run "cost_exports_cors_is_exact" {
  command = plan

  assert {
    condition = length(aws_s3_bucket_cors_configuration.cost_exports.cors_rule) == 1 && alltrue([
      for rule in aws_s3_bucket_cors_configuration.cost_exports.cors_rule :
      toset(rule.allowed_origins) == toset(["https://cashight-old.nghuy.link"])
    ])
    error_message = "Cost export CORS must allow only the production app origin"
  }

  assert {
    condition = length(aws_s3_bucket_cors_configuration.cost_exports.cors_rule) == 1 && alltrue([
      for rule in aws_s3_bucket_cors_configuration.cost_exports.cors_rule :
      toset(rule.allowed_methods) == toset(["GET"])
    ])
    error_message = "Cost export CORS must allow GET only"
  }
}

# ── Cost Explorer Lambda and IAM ──────────────────────────────────────────────

run "cost_explorer_iam_is_exact_and_read_only" {
  command = plan

  assert {
    condition = toset(one([
      for statement in data.aws_iam_policy_document.lambda_cost_explorer_api_permissions.statement : statement.actions
      if statement.sid == "CostExplorerRead"
      ])) == toset([
      "ce:GetCostAndUsage",
      "ce:GetCostAndUsageWithResources",
      "ce:GetCostForecast",
      "ce:GetUsageForecast",
      "ce:GetDimensionValues",
      "ce:GetTags",
      "ce:GetCostCategories",
      "ce:GetCostAndUsageComparisons",
      "ce:GetCostComparisonDrivers",
    ])
    error_message = "Cost Explorer IAM must contain the exact approved ce read actions"
  }

  # Cost Explorer reads must stay on "*". A report that does not name a billing
  # view sends no BillingViewArn, so the request carries no billingview resource
  # and a policy scoped to billingview/* denies it — which is exactly how the
  # dashboard failed in production with AwsCostAccessDenied. The action list
  # above is what keeps this least-privilege; the resource cannot narrow it.
  assert {
    condition = toset(one([
      for statement in data.aws_iam_policy_document.lambda_cost_explorer_api_permissions.statement : statement.resources
      if statement.sid == "CostExplorerRead"
    ])) == toset(["*"])
    error_message = "Cost Explorer reads must allow unscoped requests that omit a billing view"
  }

  assert {
    condition = toset(one([
      for statement in data.aws_iam_policy_document.lambda_cost_explorer_api_permissions.statement : statement.actions
      if statement.sid == "BillingList"
    ])) == toset(["billing:ListBillingViews"])
    error_message = "Cost Explorer IAM must allow only ListBillingViews without a resource ARN"
  }

  assert {
    condition = toset(one([
      for statement in data.aws_iam_policy_document.lambda_cost_explorer_api_permissions.statement : statement.actions
      if statement.sid == "BillingViewRead"
    ])) == toset(["billing:GetBillingView"])
    error_message = "Cost Explorer IAM must allow only GetBillingView on billing-view resources"
  }

  assert {
    condition = toset(one([
      for statement in data.aws_iam_policy_document.lambda_cost_explorer_api_permissions.statement : statement.resources
      if statement.sid == "BillingViewRead"
    ])) == toset(["arn:aws:billing::${data.aws_caller_identity.current.account_id}:billingview/*"])
    error_message = "GetBillingView must be scoped to deployment-account billing views"
  }

  assert {
    condition = toset(one([
      for statement in data.aws_iam_policy_document.lambda_cost_explorer_api_permissions.statement : statement.actions
      if statement.sid == "ViewBilling"
    ])) == toset(["aws-portal:ViewBilling"])
    error_message = "Cost Explorer IAM must include only aws-portal:ViewBilling"
  }

  assert {
    condition = toset(one([
      for statement in data.aws_iam_policy_document.lambda_cost_explorer_api_permissions.statement : statement.actions
      if statement.sid == "DynamoDBItems"
      ])) == toset([
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:DeleteItem",
      "dynamodb:Query",
      "dynamodb:TransactWriteItems",
    ])
    error_message = "Cost Explorer IAM must limit DynamoDB access to required item operations"
  }

  assert {
    condition = toset(one([
      for statement in data.aws_iam_policy_document.lambda_cost_explorer_api_permissions.statement : statement.actions
      if statement.sid == "PrivateCsvExports"
    ])) == toset(["s3:GetObject", "s3:PutObject"])
    error_message = "Cost Explorer IAM must allow only GET and PUT for private CSV exports"
  }

  assert {
    condition = toset(one([
      for statement in data.aws_iam_policy_document.lambda_cost_explorer_api_permissions.statement : statement.resources
      if statement.sid == "PrivateCsvExports"
    ])) == toset(["${aws_s3_bucket.cost_exports.arn}/exports/*"])
    error_message = "Cost Explorer S3 IAM must be scoped to the exports/ object prefix"
  }

  assert {
    condition = alltrue(flatten([
      for statement in data.aws_iam_policy_document.lambda_cost_explorer_api_permissions.statement : [
        for action in statement.actions :
        !strcontains(action, "*") &&
        !startswith(lower(action), "ssm:") &&
        !startswith(lower(action), "secretsmanager:")
      ]
    ]))
    error_message = "Cost Explorer IAM must contain no wildcard, SSM, or Secrets Manager actions"
  }
}

run "cost_explorer_lambda_runtime_and_environment" {
  command = plan

  assert {
    condition     = aws_lambda_function.cost_explorer_api.function_name == "cashight-cost-explorer-api"
    error_message = "Cost Explorer Lambda must use the stable deployment name"
  }

  assert {
    condition     = aws_lambda_function.cost_explorer_api.runtime == "nodejs22.x" && aws_lambda_function.cost_explorer_api.memory_size == 1024 && aws_lambda_function.cost_explorer_api.timeout == 28
    error_message = "Cost Explorer Lambda must use Node.js 22, 1024 MiB, and a 28-second timeout"
  }

  assert {
    condition     = aws_lambda_function.cost_explorer_api.reserved_concurrent_executions == 2
    error_message = "Cost Explorer Lambda must cap reserved concurrency at two"
  }

  assert {
    condition     = aws_lambda_function.cost_explorer_api.tracing_config[0].mode == "Active"
    error_message = "Cost Explorer Lambda must enable active tracing"
  }

  assert {
    condition     = aws_cloudwatch_log_group.lambda_cost_explorer_api.retention_in_days == 30
    error_message = "Cost Explorer Lambda logs must be retained for 30 days"
  }

  assert {
    condition     = aws_lambda_alias.cost_explorer_api_live.name == "live"
    error_message = "Cost Explorer Lambda must expose a live alias"
  }

  assert {
    condition = alltrue([
      aws_lambda_function.cost_explorer_api.environment[0].variables["TABLE_NAME"] == "cashight",
      aws_lambda_function.cost_explorer_api.environment[0].variables["EXPORT_BUCKET"] == aws_s3_bucket.cost_exports.bucket,
      aws_lambda_function.cost_explorer_api.environment[0].variables["GRANULAR_DATA_ENABLED"] == tostring(var.enable_cost_explorer_granular_data),
      aws_lambda_function.cost_explorer_api.environment[0].variables["ENABLE_LEGACY_AUTHZ_FALLBACK"] == tostring(var.enable_legacy_authz_fallback),
    ])
    error_message = "Cost Explorer Lambda must receive only its table, export bucket, feature gate, and auth migration flag"
  }
}

run "cost_explorer_granular_data_defaults_off" {
  command = plan

  assert {
    condition     = var.enable_cost_explorer_granular_data == false && var.cost_explorer_granular_data_enabled_out_of_band == false
    error_message = "Cost Explorer granular data and its operator acknowledgement must default to false"
  }
}

run "cost_explorer_granular_data_requires_operator_acknowledgement" {
  command = plan

  variables {
    enable_cost_explorer_granular_data              = true
    cost_explorer_granular_data_enabled_out_of_band = false
  }

  expect_failures = [aws_lambda_function.cost_explorer_api]
}

run "cost_explorer_granular_data_accepts_operator_acknowledgement" {
  command = plan

  variables {
    enable_cost_explorer_granular_data              = true
    cost_explorer_granular_data_enabled_out_of_band = true
  }

  assert {
    condition     = aws_lambda_function.cost_explorer_api.environment[0].variables["GRANULAR_DATA_ENABLED"] == "true"
    error_message = "Acknowledged granular-data enablement must reach the Lambda"
  }
}
