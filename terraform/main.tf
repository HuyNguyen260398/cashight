provider "aws" {
  region = var.region
}

provider "aws" {
  alias  = "global"
  region = "us-east-1"
}

# v1's browser origin and API base URL. The one place they are set: Lambda
# ALLOWED_ORIGIN, the OpenAPI CORS origin, bucket CORS and the CSP all read
# them. v1 moves to the -old names before GKE takes the main ones
# (docs/superpowers/specs/2026-12-15-cashight-gke-main-domain-design.md).
locals {
  v1_origin     = "https://cashight.nghuy.link"
  v1_api_origin = "https://api.cashight.nghuy.link"
}
