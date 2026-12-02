# Persistent data plane of the GKE stack (DynamoDB, S3, SQS). Separate from
# terraform/v2-gke so that no cluster teardown can delete it.
# Applied from the workstation only; CI runs validate and test.
terraform {
  backend "s3" {
    bucket       = "cashight-tfstate"
    key          = "cashight/v2-gke-data/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    kms_key_id   = "alias/cashight-tfstate"
    use_lockfile = true
  }
}
