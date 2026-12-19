# Credentials come from the environment (aws configure export-credentials),
# as for the other roots in this repository.
provider "aws" {
  region = var.region

  default_tags {
    tags = local.tags
  }
}

provider "google" {
  project = var.project_id

  default_labels = {
    project     = "cashight"
    environment = "v2-gke-data"
    managed-by  = "terraform"
  }
}
