# Google: Application Default Credentials with quota project `cashight`
# (docs/v2-gke.md). AWS: credentials from the environment
# (aws configure export-credentials), as for the other roots.
provider "google" {
  project        = var.project_id
  region         = var.region
  default_labels = local.labels
}

# The Budget API needs a quota project with user credentials (ADC):
# user_project_override bills its quota to the project, which has
# billingbudgets enabled (main.tf).
provider "google" {
  alias                 = "billing"
  project               = var.project_id
  region                = var.region
  billing_project       = var.project_id
  user_project_override = true
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = local.tags
  }
}

# CloudFront certificates must live in us-east-1.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = local.tags
  }
}

# In-cluster bootstrap (kubernetes.tf) over the DNS-based control-plane
# endpoint, the only one. It presents a publicly trusted certificate, so no
# cluster CA is configured; the token is the caller's Google access token.
data "google_client_config" "this" {}

provider "kubernetes" {
  host  = "https://${local.cluster_dns_endpoint}"
  token = data.google_client_config.this.access_token
}
