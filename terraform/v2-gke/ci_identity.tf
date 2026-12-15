# Keyless CI identity on Google: GitHub's OIDC token is exchanged through
# Workload Identity Federation for the cashight-v2-gke-ci service account. No
# service account key exists. The provider accepts only this repository's
# release branches: cashight-gke while releases move to main, then main only
# (main-domain plan Tasks 4 and 6).

resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
  description               = "GitHub Actions for the Cashight GKE stack"

  depends_on = [google_project_service.this]
}

resource "google_iam_workload_identity_pool_provider" "cashight" {
  #checkov:skip=CKV_GCP_125:The condition pins assertion.repository and assertion.ref exactly (this repository's release branches), which is what a pinned assertion.sub would assert; the check only recognises the sub form. The exact string is a plan Global Constraint and is pinned by terraform test.
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "cashight"
  display_name                       = "cashight (cashight-gke)"

  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.repository" = "assertion.repository"
    "attribute.ref"        = "assertion.ref"
  }

  attribute_condition = "assertion.repository == '${var.github_repository}' && assertion.ref in ['refs/heads/cashight-gke', 'refs/heads/main']"

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account" "ci" {
  account_id   = "cashight-v2-gke-ci"
  display_name = "Cashight GKE release (GitHub Actions)"

  depends_on = [google_project_service.this]
}

# Only principals from this repository (and, through the provider's
# condition, only its release branches) may impersonate the account.
resource "google_service_account_iam_member" "ci_workload_identity" {
  service_account_id = google_service_account.ci.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/${var.github_repository}"
}

# Push images to this repository only.
resource "google_artifact_registry_repository_iam_member" "ci_writer" {
  location   = google_artifact_registry_repository.cashight.location
  repository = google_artifact_registry_repository.cashight.name
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.ci.email}"
}

# get-credentials and the DNS endpoint (container.clusters.connect). In-cluster
# rights come from Kubernetes RBAC (kubernetes.tf). Non-authoritative: the
# project is shared.
resource "google_project_iam_member" "ci_cluster_viewer" {
  project = var.project_id
  role    = "roles/container.clusterViewer"
  member  = "serviceAccount:${google_service_account.ci.email}"
}
