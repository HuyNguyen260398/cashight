# Google: Application Default Credentials with quota project `cashight`
# (docs/gke.md). AWS: credentials from the environment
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

# In-cluster bootstrap (kubernetes.tf) over the DNS-based control-plane
# endpoint, the only one. It presents a publicly trusted certificate, so no
# cluster CA is configured; the token is the caller's Google access token.
data "google_client_config" "this" {}

provider "kubernetes" {
  host  = "https://${local.cluster_dns_endpoint}"
  token = data.google_client_config.this.access_token
}

# Argo CD's charts (argocd.tf), over the same endpoint and with the same token.
provider "helm" {
  kubernetes = {
    host  = "https://${local.cluster_dns_endpoint}"
    token = data.google_client_config.this.access_token
  }
}
