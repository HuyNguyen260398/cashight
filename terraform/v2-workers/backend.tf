# The GKE stack's worker Lambdas, in their own root so that neither a cluster
# teardown (terraform/v2-gke) nor a data-plane change (terraform/v2-gke-data)
# touches them. Same bucket as the other roots, its own key. Applied from the
# workstation only; CI runs validate and test, never plan or apply.
terraform {
  backend "s3" {
    bucket       = "cashight-tfstate"
    key          = "cashight/v2-workers/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    kms_key_id   = "alias/cashight-tfstate"
    use_lockfile = true
  }
}
