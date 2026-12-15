# The Cashight API's IAM grants, shared by terraform/v2-minimal and
# terraform/v2-gke. aws_iam_policy_document renders locally, so the real
# provider runs with dummy keys and every AWS lookup skipped: no credentials,
# no network. (A mock_provider would replace the rendered JSON with a random
# string, and these assertions read the JSON.)

provider "aws" {
  region                      = "ap-southeast-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
}

variables {
  account_id              = "111122223333"
  table_arn               = "arn:aws:dynamodb:ap-southeast-1:111122223333:table/test"
  uploads_bucket_arn      = "arn:aws:s3:::test-uploads"
  statements_bucket_arn   = "arn:aws:s3:::test-statements"
  cost_exports_bucket_arn = "arn:aws:s3:::test-cost-exports"
}

run "statement_order_and_sids" {
  command = plan

  assert {
    condition = output.statement_sids == [
      "S3PutUploads",
      "S3ReadDeleteStatements",
      "DynamoDBAccess",
      "CostExplorerRead",
      "BillingRead",
      "BillingViewRead",
      "DynamoDBItems",
      "PrivateCsvExports",
      "S3WriteInvoiceUploads",
      "S3ReadDeleteInvoices",
    ]
    error_message = "the API grants are the union of the api and aws-api grants minus GetGeminiKey, in this order"
  }
}

run "no_gemini_key" {
  command = plan

  assert {
    condition     = !strcontains(output.policy_json, "ssm:GetParameter")
    error_message = "AI summaries are off, so the API must not read the Gemini key"
  }
}

run "resources_follow_the_inputs" {
  command = plan

  assert {
    condition = alltrue([
      strcontains(output.policy_json, "arn:aws:s3:::test-uploads/uploads/*"),
      strcontains(output.policy_json, "arn:aws:s3:::test-statements/users/*"),
      strcontains(output.policy_json, "arn:aws:s3:::test-cost-exports/exports/*"),
      strcontains(output.policy_json, "arn:aws:dynamodb:ap-southeast-1:111122223333:table/test"),
      strcontains(output.policy_json, "arn:aws:billing::111122223333:billingview/*"),
    ])
    error_message = "every resource ARN is built from the module inputs"
  }
}
