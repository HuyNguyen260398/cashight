data "aws_caller_identity" "current" {}

# terraform/shared: the Cognito pool v2 uses. Read only: nothing in this
# root writes a shared resource.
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
  account_id = data.aws_caller_identity.current.account_id
  v2_origin  = "https://cashight-v2.nghuy.link"
  tags = {
    Project     = "cashight"
    Environment = "v2"
    ManagedBy   = "Terraform"
  }
}
