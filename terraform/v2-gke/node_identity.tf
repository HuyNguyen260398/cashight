# What the cluster's nodes may do in Google Cloud. They run as the project's
# default Compute Engine service account, which Google creates with Editor.
# Only the nodes use it: the API and the release have their own identities.
#
# The two grants below are all the nodes need: write logs and metrics, and
# pull this stack's images. Apply them before the removal, so a node never
# lacks the right to pull an image (docs/v2-gke.md §9).

locals {
  node_service_account = "serviceAccount:${data.google_project.this.number}-compute@developer.gserviceaccount.com"
}

resource "google_project_iam_member" "node_default" {
  #checkov:skip=CKV_GCP_46:An existing Autopilot cluster cannot change its node service account, so a dedicated one means a new cluster. This role only writes logs and metrics, and it replaces Editor.
  project = var.project_id
  role    = "roles/container.defaultNodeServiceAccount"
  member  = local.node_service_account
}

resource "google_artifact_registry_repository_iam_member" "node_reader" {
  location   = google_artifact_registry_repository.cashight.location
  repository = google_artifact_registry_repository.cashight.name
  role       = "roles/artifactregistry.reader"
  member     = local.node_service_account
}

# Google granted Editor, not Terraform, so it is removed rather than managed.
# Destroying this resource does not grant it again.
resource "google_project_iam_member_remove" "node_editor" {
  project = var.project_id
  role    = "roles/editor"
  member  = local.node_service_account

  depends_on = [
    google_project_iam_member.node_default,
    google_artifact_registry_repository_iam_member.node_reader,
  ]
}
