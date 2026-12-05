# The merged Cashight API's IAM grants, shared by terraform/v2-minimal and
# terraform/v2-gke so the two stacks cannot drift apart. Each root attaches
# policy_json to its own role and passes its own data stores.

locals {
  # Copied from terraform/platform/workloads.tf (local.workloads.api and
  # local.workloads["aws-api"]): their union, minus both GetGeminiKey grants,
  # as AI summaries are off in v2 minimal and on GKE (spec §5.4). Keep in sync.
  api_statements = [
    # api: uploads, upload-status, statements, dashboard, session-capabilities
    { sid = "S3PutUploads", actions = ["s3:PutObject"], resources = ["${var.uploads_bucket_arn}/uploads/*"] },
    { sid = "S3ReadDeleteStatements", actions = ["s3:GetObject", "s3:DeleteObject"], resources = ["${var.statements_bucket_arn}/users/*"] },
    { sid = "DynamoDBAccess", actions = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Query", "dynamodb:DeleteItem"], resources = [var.table_arn] },
    # aws-api: cost-explorer, aws-invoices
    {
      sid = "CostExplorerRead"
      actions = [
        "ce:GetCostAndUsage",
        "ce:GetCostAndUsageWithResources",
        "ce:GetCostForecast",
        "ce:GetUsageForecast",
        "ce:GetDimensionValues",
        "ce:GetTags",
        "ce:GetCostCategories",
        "ce:GetCostAndUsageComparisons",
        "ce:GetCostComparisonDrivers",
      ]
      resources = ["*"]
    },
    # Neither action supports resource-level permissions.
    { sid = "BillingRead", actions = ["billing:ListBillingViews", "aws-portal:ViewBilling"], resources = ["*"] },
    { sid = "BillingViewRead", actions = ["billing:GetBillingView"], resources = ["arn:aws:billing::${var.account_id}:billingview/*"] },
    { sid = "DynamoDBItems", actions = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:TransactWriteItems"], resources = [var.table_arn] },
    { sid = "PrivateCsvExports", actions = ["s3:GetObject", "s3:PutObject"], resources = ["${var.cost_exports_bucket_arn}/exports/*"] },
    { sid = "S3WriteInvoiceUploads", actions = ["s3:PutObject"], resources = ["${var.uploads_bucket_arn}/uploads/aws-invoices/*"] },
    { sid = "S3ReadDeleteInvoices", actions = ["s3:GetObject", "s3:DeleteObject"], resources = ["${var.statements_bucket_arn}/users/*/aws-invoices/*"] },
  ]
}

data "aws_iam_policy_document" "api" {
  #checkov:skip=CKV_AWS_356:Cost Explorer and billing list actions support no resource-level permissions.
  dynamic "statement" {
    for_each = local.api_statements
    content {
      sid       = statement.value.sid
      effect    = "Allow"
      actions   = statement.value.actions
      resources = statement.value.resources
    }
  }
}
