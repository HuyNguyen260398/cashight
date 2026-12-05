# Google: Application Default Credentials with quota project `cashight`
# (docs/v2-gke.md). AWS: credentials from the environment
# (aws configure export-credentials), as for the other roots.
provider "google" {
  project        = var.project_id
  region         = var.region
  default_labels = local.labels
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
