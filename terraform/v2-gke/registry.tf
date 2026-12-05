resource "google_artifact_registry_repository" "cashight" {
  #checkov:skip=CKV_GCP_84:Google-managed encryption, as for the AWS buckets' SSE-S3; a customer-managed key adds KMS cost without a compliance need.
  repository_id = "cashight"
  location      = var.region
  format        = "DOCKER"
  description   = "Cashight backend images for the GKE stack"

  # Images are pinned by digest, so tags are never rewritten in place.
  cleanup_policy_dry_run = false

  cleanup_policies {
    id     = "keep-10-most-recent"
    action = "KEEP"

    most_recent_versions {
      keep_count = 10
    }
  }

  cleanup_policies {
    id     = "delete-untagged-after-14-days"
    action = "DELETE"

    condition {
      tag_state  = "UNTAGGED"
      older_than = "1209600s"
    }
  }

  depends_on = [google_project_service.this]
}
