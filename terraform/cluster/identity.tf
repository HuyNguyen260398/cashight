# The API pod reaches AWS with its Kubernetes service account token,
# exchanged through STS AssumeRoleWithWebIdentity against GKE's issuer. The
# role trusts exactly one subject and one audience.

resource "aws_iam_openid_connect_provider" "gke" {
  url            = local.cluster_issuer_url
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "api_assume_role" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.gke.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${trimprefix(local.cluster_issuer_url, "https://")}:sub"
      values   = ["system:serviceaccount:cashight:cashight-api"]
    }

    condition {
      test     = "StringEquals"
      variable = "${trimprefix(local.cluster_issuer_url, "https://")}:aud"
      values   = ["sts.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "api" {
  name               = local.api_name
  assume_role_policy = data.aws_iam_policy_document.api_assume_role.json
}

# The API's grants: on the shared table and statements bucket, and on the
# uploads and cost exports (docs/gke.md §13).
module "api_access" {
  source = "../modules/cashight_api_access"

  account_id              = local.account_id
  table_arn               = local.shared.table_arn
  uploads_bucket_arn      = local.data.uploads_bucket_arn
  statements_bucket_arn   = "arn:aws:s3:::${local.shared.statements_bucket_name}"
  cost_exports_bucket_arn = local.data.cost_exports_bucket_arn
}

resource "aws_iam_role_policy" "api" {
  name   = local.api_name
  role   = aws_iam_role.api.id
  policy = module.api_access.policy_json
}


# ── The machines' account ────────────────────────────────────────────────────

# All a machine needs: write logs and metrics, and pull this stack's images.
resource "google_service_account" "nodes" {
  account_id   = "${var.cluster_name}-nodes"
  display_name = "Machines of ${var.cluster_name}"
}

resource "google_project_iam_member" "nodes_default" {
  project = var.project_id
  role    = "roles/container.defaultNodeServiceAccount"
  member  = "serviceAccount:${google_service_account.nodes.email}"
}

resource "google_artifact_registry_repository_iam_member" "nodes_reader" {
  location   = var.region
  repository = local.gke.artifact_registry_name
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.nodes.email}"
}
