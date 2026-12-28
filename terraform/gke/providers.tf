# Google: Application Default Credentials with quota project `cashight`
# (docs/gke.md). AWS: credentials from the environment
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
