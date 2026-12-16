provider "aws" {
  region = var.region
}

provider "aws" {
  alias  = "global"
  region = "us-east-1"
}

# v1's browser origin and API base URL. The one place they are set: Lambda
# ALLOWED_ORIGIN, the OpenAPI CORS origin, bucket CORS and the CSP all read
# them, and application-deploy.yaml builds and smoke-tests the same two
# (scripts/__tests__/application-deploy-hosts.test.ts). v1 lives on the -old
# names so GKE can take the main ones
# (docs/superpowers/specs/2026-12-15-cashight-gke-main-domain-design.md).
locals {
  v1_origin     = "https://cashight-old.nghuy.link"
  v1_api_origin = "https://api.cashight-old.nghuy.link"
}
