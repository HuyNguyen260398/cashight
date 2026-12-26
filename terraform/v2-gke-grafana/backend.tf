# Same bucket and key as terraform/v2-gke, its own state. Applied from the
# workstation only: the Grafana token exists nowhere else.
terraform {
  backend "s3" {
    bucket       = "cashight-tfstate"
    key          = "cashight/v2-gke-grafana/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    kms_key_id   = "alias/cashight-tfstate"
    use_lockfile = true
  }
}
