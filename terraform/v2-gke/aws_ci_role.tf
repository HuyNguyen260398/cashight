# The AWS role the GKE release workflow assumes: deploy the web app to this
# stack's bucket and distribution, read the smoke client's secret, and update
# the two cashight-gcp worker Lambdas and the shared auth guard. Copied from terraform/v2/ci.tf's
# cashight-v2-ci policy, minus ECR and EKS (images go to Artifact Registry),
# scoped to this stack's own resources. cashight-v2-github-ci is not changed.

# Account-global, owned elsewhere; referenced, as in terraform/v2/ci.tf.
data "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"
}

locals {
  # cashight-gke while releases move to main, then main only (main-domain plan
  # Tasks 4 and 6).
  github_ci_subjects = [for branch in ["cashight-gke", "main"] : "repo:${var.github_repository}:ref:refs/heads/${branch}"]
  user_pool_arn      = "arn:aws:cognito-idp:${var.aws_region}:${local.account_id}:userpool/${local.user_pool_id}"
  # The two cashight-gcp workers and the shared auth guard (terraform/shared),
  # the Cognito pool's trigger, whose releases moved here from v1.
  deploy_functions = ["cashight-gcp-parser-worker", "cashight-gcp-invoice-parser-worker", "cashight-auth-guard"]
}

data "aws_iam_policy_document" "github_ci_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [data.aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = local.github_ci_subjects
    }
  }
}

resource "aws_iam_role" "github_ci" {
  name                 = "cashight-gke-github-ci"
  description          = "cashight-gke CI: deploy the GKE stack's web app and worker Lambdas."
  assume_role_policy   = data.aws_iam_policy_document.github_ci_trust.json
  max_session_duration = 3600
}

data "aws_iam_policy_document" "github_ci" {
  statement {
    sid    = "SpaDeploy"
    effect = "Allow"
    actions = [
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:GetObject",
      "s3:ListBucket",
    ]
    resources = [
      aws_s3_bucket.frontend.arn,
      "${aws_s3_bucket.frontend.arn}/*",
    ]
  }

  statement {
    sid    = "SpaInvalidate"
    effect = "Allow"
    actions = [
      "cloudfront:CreateInvalidation",
      "cloudfront:GetInvalidation",
      "cloudfront:ListInvalidations",
    ]
    resources = [aws_cloudfront_distribution.frontend.arn]
  }

  # Smoke tests mint a token from the shared smoke client: describe only, on
  # this pool only.
  statement {
    sid       = "ReadSmokeClientSecret"
    effect    = "Allow"
    actions   = ["cognito-idp:DescribeUserPoolClient"]
    resources = [local.user_pool_arn]
  }

  # The release deploys the worker Lambdas' code, publishes a version and
  # moves (or, on rollback, restores) the live alias. These two functions
  # only; the bare ARN covers the function, :* its versions and aliases.
  statement {
    sid    = "DeployGkeWorkers"
    effect = "Allow"
    actions = [
      "lambda:UpdateFunctionCode",
      "lambda:PublishVersion",
      "lambda:GetFunction",
      "lambda:GetFunctionConfiguration",
      "lambda:GetAlias",
      "lambda:UpdateAlias",
    ]
    resources = flatten([
      for name in local.deploy_functions : [
        "arn:aws:lambda:${var.aws_region}:${local.account_id}:function:${name}",
        "arn:aws:lambda:${var.aws_region}:${local.account_id}:function:${name}:*",
      ]
    ])
  }
}

resource "aws_iam_role_policy" "github_ci" {
  name   = "cashight-gke-ci"
  role   = aws_iam_role.github_ci.id
  policy = data.aws_iam_policy_document.github_ci.json
}
