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

locals {
  data       = data.terraform_remote_state.data.outputs
  account_id = data.aws_caller_identity.current.account_id

  tags = {
    Environment = "v2-workers"
    ManagedBy   = "Terraform"
    Project     = "cashight"
  }
}
