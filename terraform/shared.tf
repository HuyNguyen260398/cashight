# terraform/shared owns what GKE and v1 both use: the table, the statements
# bucket, the Cognito pool and its auth guard, the state bucket and KMS key,
# the infrastructure role and the SSM secrets.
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
  shared = data.terraform_remote_state.shared.outputs
}
