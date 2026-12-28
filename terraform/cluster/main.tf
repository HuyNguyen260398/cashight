# Everything that belongs to one GKE cluster and goes when it goes. What
# outlives a cluster (web app, sign-in, image registry, release accounts, DNS,
# alerts) is in terraform/gke, which reads nothing from here.

data "aws_caller_identity" "current" {}

# Upload and cost-export buckets. Read only.
data "terraform_remote_state" "data" {
  backend = "s3"

  config = {
    bucket     = "cashight-tfstate"
    key        = "cashight/data/terraform.tfstate"
    region     = "ap-southeast-1"
    encrypt    = true
    kms_key_id = "alias/cashight-tfstate"
  }
}

# Table and statements bucket. Read only.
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

# Release account, image registry, API hostname and certificate approval.
data "terraform_remote_state" "gke" {
  backend = "s3"

  config = {
    bucket     = "cashight-tfstate"
    key        = "cashight/gke/terraform.tfstate"
    region     = "ap-southeast-1"
    encrypt    = true
    kms_key_id = "alias/cashight-tfstate"
  }
}

locals {
  account_id = data.aws_caller_identity.current.account_id
  data       = data.terraform_remote_state.data.outputs
  shared     = data.terraform_remote_state.shared.outputs
  gke        = data.terraform_remote_state.gke.outputs

  # terraform/gke finds the live cluster's address by this name.
  api_name = "${var.cluster_name}-api"

  labels = {
    environment = "gke"
    project     = "cashight"
    managed-by  = "terraform"
  }

  tags = {
    Project     = "cashight"
    Environment = "gke"
    ManagedBy   = "Terraform"
  }
}
