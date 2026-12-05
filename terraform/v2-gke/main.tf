data "aws_caller_identity" "current" {}

# The GKE stack's own data plane (Task 2a). Read only.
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

# v1 values this stack needs (the shared Cognito user pool). Read only:
# nothing in this root writes a v1 resource.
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
  account_id   = data.aws_caller_identity.current.account_id
  data         = data.terraform_remote_state.data.outputs
  user_pool_id = data.terraform_remote_state.v1.outputs.cognito_user_pool_id

  app_hostname = "cashight-gcp.nghuy.link"
  api_hostname = "api.cashight-gcp.nghuy.link"

  labels = {
    environment = "v2-gke"
    project     = "cashight"
    managed-by  = "terraform"
  }

  tags = {
    Project     = "cashight"
    Environment = "v2-gke"
    ManagedBy   = "Terraform"
  }

  # The project is shared and predates this stack, so services are enabled
  # but never disabled on destroy.
  project_services = toset([
    "artifactregistry.googleapis.com",
    "billingbudgets.googleapis.com",
    "certificatemanager.googleapis.com",
    "compute.googleapis.com",
    "container.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "sts.googleapis.com",
  ])
}

resource "google_project_service" "this" {
  for_each = local.project_services

  service            = each.value
  disable_on_destroy = false
}
