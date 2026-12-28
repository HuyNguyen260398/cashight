# Resources GKE and v1 both depend on (spec docs/superpowers/specs/
# 2026-12-15-cashight-gke-main-domain-design.md §5 Phase 1). Never destroyed:
# retiring v1 destroys terraform/legacy/ only.
terraform {
  backend "s3" {
    bucket       = "cashight-tfstate"
    key          = "cashight/shared/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    kms_key_id   = "alias/cashight-tfstate"
    use_lockfile = true
  }
}
