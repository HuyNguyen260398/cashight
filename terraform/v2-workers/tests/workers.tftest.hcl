# Run with: terraform test (from terraform/v2-workers/). Mock providers: no AWS
# credentials or data-root state needed.

# Computed strings default to random text, which the AWS provider rejects
# where it expects a policy document or an ARN.
mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::111122223333:role/mock" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:ap-southeast-1:111122223333:log-group:mock" }
  }
  mock_resource "aws_lambda_function" {
    defaults = {
      arn           = "arn:aws:lambda:ap-southeast-1:111122223333:function:mock"
      qualified_arn = "arn:aws:lambda:ap-southeast-1:111122223333:function:mock:1"
      version       = "1"
    }
  }
  mock_resource "aws_lambda_alias" {
    defaults = { arn = "arn:aws:lambda:ap-southeast-1:111122223333:function:mock:live" }
  }
}
mock_provider "archive" {}

override_data {
  target = data.aws_caller_identity.current
  values = { account_id = "111122223333" }
}

# terraform/shared's outputs: the table and statements bucket v1 and this
# stack share.
override_data {
  target = data.terraform_remote_state.shared
  values = {
    outputs = {
      statements_bucket_name = "cashight-statements"
      table_name             = "cashight"
      table_arn              = "arn:aws:dynamodb:ap-southeast-1:111122223333:table/cashight"
    }
  }
}

# terraform/v2-gke-data's outputs.
override_data {
  target = data.terraform_remote_state.data
  values = {
    outputs = {
      table_name               = "cashight-gcp"
      table_arn                = "arn:aws:dynamodb:ap-southeast-1:111122223333:table/cashight-gcp"
      statements_bucket_name   = "cashight-gcp-statements-111122223333"
      statements_bucket_arn    = "arn:aws:s3:::cashight-gcp-statements-111122223333"
      uploads_bucket_name      = "cashight-gcp-uploads-111122223333"
      uploads_bucket_arn       = "arn:aws:s3:::cashight-gcp-uploads-111122223333"
      cost_exports_bucket_name = "cashight-gcp-cost-exports-111122223333"
      cost_exports_bucket_arn  = "arn:aws:s3:::cashight-gcp-cost-exports-111122223333"
      parse_queue_arn          = "arn:aws:sqs:ap-southeast-1:111122223333:cashight-gcp-parse"
      parse_queue_url          = "https://sqs.ap-southeast-1.amazonaws.com/111122223333/cashight-gcp-parse"
      invoice_parse_queue_arn  = "arn:aws:sqs:ap-southeast-1:111122223333:cashight-gcp-invoice-parse"
      invoice_parse_queue_url  = "https://sqs.ap-southeast-1.amazonaws.com/111122223333/cashight-gcp-invoice-parse"
    }
  }
}

# Alias ARNs are otherwise unknown until apply.
override_resource {
  target          = aws_lambda_alias.parser_worker_live
  override_during = plan
  values          = { arn = "arn:aws:lambda:ap-southeast-1:111122223333:function:cashight-gcp-parser-worker:live" }
}

override_resource {
  target          = aws_lambda_alias.invoice_parser_worker_live
  override_during = plan
  values          = { arn = "arn:aws:lambda:ap-southeast-1:111122223333:function:cashight-gcp-invoice-parser-worker:live" }
}

run "names" {
  command = plan

  assert {
    condition = (
      aws_lambda_function.parser_worker.function_name == "cashight-gcp-parser-worker" &&
      aws_lambda_function.invoice_parser_worker.function_name == "cashight-gcp-invoice-parser-worker"
    )
    error_message = "function names"
  }

  assert {
    condition = (
      aws_iam_role.parser_worker.name == "cashight-gcp-parser-worker" &&
      aws_iam_role.invoice_parser_worker.name == "cashight-gcp-invoice-parser-worker" &&
      aws_iam_role_policy.parser_worker.name == "cashight-gcp-parser-worker" &&
      aws_iam_role_policy.invoice_parser_worker.name == "cashight-gcp-invoice-parser-worker"
    )
    error_message = "role and policy names"
  }

  assert {
    condition = (
      aws_cloudwatch_log_group.parser_worker.name == "/aws/lambda/cashight-gcp-parser-worker" &&
      aws_cloudwatch_log_group.invoice_parser_worker.name == "/aws/lambda/cashight-gcp-invoice-parser-worker" &&
      aws_cloudwatch_log_group.parser_worker.retention_in_days == 7 &&
      aws_cloudwatch_log_group.invoice_parser_worker.retention_in_days == 7
    )
    error_message = "7-day log groups named after the functions"
  }
}

# Sizing exactly as terraform/v2-minimal/workers.tf.
run "sizing" {
  command = plan

  assert {
    condition = alltrue([
      for f in [aws_lambda_function.parser_worker, aws_lambda_function.invoice_parser_worker] :
      f.architectures == tolist(["arm64"]) && f.runtime == "nodejs22.x" && f.ephemeral_storage[0].size == 1024 && f.publish == true
    ])
    error_message = "arm64, nodejs22.x, 1024 MB ephemeral storage, published versions"
  }

  assert {
    condition = (
      aws_lambda_function.parser_worker.memory_size == 1536 &&
      aws_lambda_function.parser_worker.timeout == 120 &&
      aws_lambda_function.parser_worker.reserved_concurrent_executions == 2
    )
    error_message = "parser sizing"
  }

  assert {
    condition = (
      aws_lambda_function.invoice_parser_worker.memory_size == 2048 &&
      aws_lambda_function.invoice_parser_worker.timeout == 300 &&
      aws_lambda_function.invoice_parser_worker.reserved_concurrent_executions == 1
    )
    error_message = "invoice parser sizing"
  }
}

run "event_sources" {
  command = plan

  assert {
    condition = alltrue([
      for m in [aws_lambda_event_source_mapping.parser_worker, aws_lambda_event_source_mapping.invoice_parser_worker] :
      m.batch_size == 1 && m.function_response_types == toset(["ReportBatchItemFailures"]) && m.maximum_batching_window_in_seconds == 0
    ])
    error_message = "batch size 1 with partial batch failures"
  }

  assert {
    condition = (
      aws_lambda_event_source_mapping.parser_worker.event_source_arn == "arn:aws:sqs:ap-southeast-1:111122223333:cashight-gcp-parse" &&
      aws_lambda_event_source_mapping.invoice_parser_worker.event_source_arn == "arn:aws:sqs:ap-southeast-1:111122223333:cashight-gcp-invoice-parse"
    )
    error_message = "the cashight-gcp queues, from the data root"
  }

  assert {
    condition = (
      aws_lambda_event_source_mapping.parser_worker.function_name == aws_lambda_alias.parser_worker_live.arn &&
      aws_lambda_event_source_mapping.invoice_parser_worker.function_name == aws_lambda_alias.invoice_parser_worker_live.arn &&
      aws_lambda_alias.parser_worker_live.name == "live" &&
      aws_lambda_alias.invoice_parser_worker_live.name == "live"
    )
    error_message = "event source mappings target the live aliases"
  }
}

run "environment" {
  command = plan

  assert {
    condition = alltrue([
      for f in [aws_lambda_function.parser_worker, aws_lambda_function.invoice_parser_worker] :
      f.environment[0].variables["TABLE_NAME"] == "cashight" &&
      f.environment[0].variables["UPLOAD_BUCKET"] == "cashight-gcp-uploads-111122223333" &&
      f.environment[0].variables["STATEMENTS_BUCKET"] == "cashight-statements" &&
      f.environment[0].variables["STORAGE_REGION"] == "ap-southeast-1"
    ])
    error_message = "table and statements bucket are v1's (shared); uploads come from the data root"
  }

  assert {
    condition     = aws_lambda_function.parser_worker.environment[0].variables["PDF_PASSWORD_PARAM"] == "/cashight/prod/pdf-password"
    error_message = "the parser reads v1's PDF password parameter"
  }

  assert {
    condition = alltrue([
      !contains(keys(aws_lambda_function.invoice_parser_worker.environment[0].variables), "PDF_PASSWORD_PARAM"),
      alltrue([
        for f in [aws_lambda_function.parser_worker, aws_lambda_function.invoice_parser_worker] :
        !contains(keys(f.environment[0].variables), "GEMINI_PARAM") &&
        !contains(keys(f.environment[0].variables), "ENABLE_LEGACY_WORKSPACE_FALLBACK")
      ]),
    ])
    error_message = "only the parser reads the PDF password; no Gemini, no legacy fallback"
  }
}

# lifecycle.ignore_changes (code and alias version, which CI owns) cannot be
# read from a plan; the v2-workers job in .github/workflows/tf-ci.yaml greps
# for it.

run "grants" {
  command = plan

  # The Logs grants name the log groups, whose ARNs are otherwise unknown.
  override_resource {
    target          = aws_cloudwatch_log_group.parser_worker
    override_during = plan
    values          = { arn = "arn:aws:logs:ap-southeast-1:111122223333:log-group:/aws/lambda/cashight-gcp-parser-worker" }
  }

  override_resource {
    target          = aws_cloudwatch_log_group.invoice_parser_worker
    override_during = plan
    values          = { arn = "arn:aws:logs:ap-southeast-1:111122223333:log-group:/aws/lambda/cashight-gcp-invoice-parser-worker" }
  }

  # The sids of terraform/v2-minimal/workers.tf (from
  # terraform/platform/workloads.tf), plus Logs.
  assert {
    condition = [for s in local.worker_statements.parser_worker : s.sid] == [
      "S3ReadDeleteUploads", "S3ReadWriteStatements", "DynamoDBAccess", "GetPdfPassword", "SQSConsume", "Logs",
    ]
    error_message = "parser worker grants"
  }

  assert {
    condition = [for s in local.worker_statements.invoice_parser_worker : s.sid] == [
      "S3ReadDeleteInvoiceUploads", "S3ReadWriteInvoices", "S3ListStatementsBucket", "DynamoDBInvoiceAccess", "SQSConsumeInvoiceQueue", "Logs",
    ]
    error_message = "invoice parser worker grants"
  }

  assert {
    condition = alltrue([
      for s in concat(local.worker_statements.parser_worker, local.worker_statements.invoice_parser_worker) :
      alltrue([for r in s.resources : !strcontains(r, "cashight-v2")])
    ])
    error_message = "no grant on a cashight-v2 store"
  }

  assert {
    condition = (
      one([for s in local.worker_statements.parser_worker : s.resources if s.sid == "GetPdfPassword"]) ==
      ["arn:aws:ssm:ap-southeast-1:111122223333:parameter/cashight/prod/pdf-password"]
    )
    error_message = "the parser reads only v1's PDF password parameter"
  }
}
