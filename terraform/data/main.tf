data "aws_caller_identity" "current" {}

locals {
  account_id = data.aws_caller_identity.current.account_id
  gcp_origin = "https://cashight.nghuy.link"
  tags = {
    Project     = "cashight"
    Environment = "gke-data"
    ManagedBy   = "Terraform"
  }
}
