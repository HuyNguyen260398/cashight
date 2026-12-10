data "aws_caller_identity" "current" {}

# The GKE stack's persistent data plane: table, buckets and parse queues.
data "terraform_remote_state" "data" {
  backend = "s3"

  config = {
    bucket     = "cashight-tfstate"
    key        = "cashight/v2-gke-data/terraform.tfstate"
    region     = "ap-southeast-1"
    encrypt    = true
    kms_key_id = "alias/cashight-tfstate"
  }
}

# v1, for its statements bucket name (shared data, below).
data "terraform_remote_state" "v1" {
  backend = "s3"

  config = {
    bucket     = "cashight-tfstate"
    key        = "cashight/terraform.tfstate"
    region     = "ap-southeast-1"
    encrypt    = true
    kms_key_id = "alias/cashight-tfstate"
  }
}

locals {
  data       = data.terraform_remote_state.data.outputs
  account_id = data.aws_caller_identity.current.account_id

  # Statements and AWS invoices are being shared with v1 (owner's choice,
  # 2026-12-10), as in terraform/v2-gke/main.tf. Step 1 grants the workers
  # v1's table and statements bucket alongside this stack's own; step 2
  # switches TABLE_NAME and STATEMENTS_BUCKET and drops the old grants.
  shared_table_name             = "cashight"
  shared_table_arn              = "arn:aws:dynamodb:${var.aws_region}:${local.account_id}:table/${local.shared_table_name}"
  shared_statements_bucket_name = data.terraform_remote_state.v1.outputs.statements_bucket_name
  shared_statements_bucket_arn  = "arn:aws:s3:::${local.shared_statements_bucket_name}"

  tags = {
    Environment = "v2-workers"
    ManagedBy   = "Terraform"
    Project     = "cashight"
  }
}
