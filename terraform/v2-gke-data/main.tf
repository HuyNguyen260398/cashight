data "aws_caller_identity" "current" {}

locals {
  account_id = data.aws_caller_identity.current.account_id
  gcp_origin = "https://cashight-gcp.nghuy.link"
  tags = {
    Project     = "cashight"
    Environment = "v2-gke-data"
    ManagedBy   = "Terraform"
  }
}
