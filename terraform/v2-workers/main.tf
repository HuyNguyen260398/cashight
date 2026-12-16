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

# terraform/shared, for the table and statements bucket shared with v1 (below).
data "terraform_remote_state" "shared" {
  backend = "s3"

  config = {
    bucket     = "cashight-tfstate"
    key        = "cashight/shared/terraform.tfstate"
    region     = "ap-southeast-1"
    encrypt    = true
    kms_key_id = "alias/cashight-tfstate"
  }
}

locals {
  data       = data.terraform_remote_state.data.outputs
  account_id = data.aws_caller_identity.current.account_id

  # Statements and AWS invoices are shared with v1 (owner's choice,
  # 2026-12-10), as in terraform/v2-gke/main.tf: the workers write parsed
  # results to v1's table and statements bucket. Uploads and queues stay this
  # stack's own. docs/v2-gke.md §13.
  shared_table_name             = data.terraform_remote_state.shared.outputs.table_name
  shared_table_arn              = data.terraform_remote_state.shared.outputs.table_arn
  shared_statements_bucket_name = data.terraform_remote_state.shared.outputs.statements_bucket_name
  shared_statements_bucket_arn  = "arn:aws:s3:::${local.shared_statements_bucket_name}"

  tags = {
    Environment = "v2-workers"
    ManagedBy   = "Terraform"
    Project     = "cashight"
  }
}
