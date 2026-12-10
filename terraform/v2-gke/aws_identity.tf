# The API pod reaches AWS with its Kubernetes service account token,
# exchanged through STS AssumeRoleWithWebIdentity against GKE's issuer. The
# role trusts exactly one subject and one audience (Review Focus 1).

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
  name               = "cashight-v2-gke-api"
  assume_role_policy = data.aws_iam_policy_document.api_assume_role.json
}

# The same grants as v2 minimal's API role, on this stack's own data plane.
module "api_access" {
  source = "../modules/cashight_api_access"

  account_id              = local.account_id
  table_arn               = local.data.table_arn
  uploads_bucket_arn      = local.data.uploads_bucket_arn
  statements_bucket_arn   = local.data.statements_bucket_arn
  cost_exports_bucket_arn = local.data.cost_exports_bucket_arn
}

resource "aws_iam_role_policy" "api" {
  name   = "cashight-v2-gke-api"
  role   = aws_iam_role.api.id
  policy = module.api_access.policy_json
}

# The same grants on v1's table and statements bucket (shared data, main.tf).
# Step 2 moves the API onto them and removes the module above.
module "api_access_shared" {
  source = "../modules/cashight_api_access"

  account_id              = local.account_id
  table_arn               = local.shared_table_arn
  uploads_bucket_arn      = local.data.uploads_bucket_arn
  statements_bucket_arn   = local.shared_statements_bucket_arn
  cost_exports_bucket_arn = local.data.cost_exports_bucket_arn
}

resource "aws_iam_role_policy" "api_shared" {
  name   = "cashight-v2-gke-api-shared"
  role   = aws_iam_role.api.id
  policy = module.api_access_shared.policy_json
}
