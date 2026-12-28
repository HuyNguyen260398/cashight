# One cluster per state. scripts/gke/apply-cluster.sh passes the key
# (cashight/cluster/<cluster_name>/terraform.tfstate) and gives each cluster its
# own working directory, so do not run terraform here by hand. Applied from the
# workstation only; CI runs validate and test.
terraform {
  backend "s3" {
    bucket       = "cashight-tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    kms_key_id   = "alias/cashight-tfstate"
    use_lockfile = true
  }
}
