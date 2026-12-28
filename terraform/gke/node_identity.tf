# Google creates the default Compute Engine service account with Editor.
# Nothing here runs as it: each cluster's machines have an account of their own
# (terraform/cluster). So it keeps no role in the project.
#
# Google granted Editor, not Terraform, so it is removed rather than managed.
# Destroying this resource does not grant it again.
resource "google_project_iam_member_remove" "node_editor" {
  project = var.project_id
  role    = "roles/editor"
  member  = "serviceAccount:${data.google_project.this.number}-compute@developer.gserviceaccount.com"
}
