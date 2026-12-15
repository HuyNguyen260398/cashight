# Always-on GKE stack: cluster, edge, web app hosting and the cross-cloud API
# role. The data plane lives in terraform/v2-gke-data, which no teardown of
# this root touches. Applied from the workstation only; CI runs validate and
# test.
terraform {
  backend "s3" {
    bucket       = "cashight-tfstate"
    key          = "cashight/v2-gke/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    kms_key_id   = "alias/cashight-tfstate"
    use_lockfile = true
  }
}
