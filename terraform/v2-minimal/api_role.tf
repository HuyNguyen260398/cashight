# The merged API's IRSA role (spec §4.2).

locals {
  api_service_account_subject = "system:serviceaccount:cashight:cashight-api"
}

data "aws_iam_policy_document" "api_assume_role" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [module.cluster.oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${module.cluster.oidc_issuer}:sub"
      values   = [local.api_service_account_subject]
    }

    condition {
      test     = "StringEquals"
      variable = "${module.cluster.oidc_issuer}:aud"
      values   = ["sts.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "api" {
  name               = "cashight-v2-min-api"
  assume_role_policy = data.aws_iam_policy_document.api_assume_role.json
}

# The grants live in the shared module so v2-minimal and v2-gke cannot drift.
module "api_access" {
  source = "../modules/cashight_api_access"

  account_id              = local.account_id
  table_arn               = local.v2.table_arn
  uploads_bucket_arn      = local.v2.uploads_bucket_arn
  statements_bucket_arn   = local.v2.statements_bucket_arn
  cost_exports_bucket_arn = local.v2.cost_exports_bucket_arn
}

resource "aws_iam_role_policy" "api" {
  name   = "cashight-v2-min-api"
  role   = aws_iam_role.api.id
  policy = module.api_access.policy_json
}
