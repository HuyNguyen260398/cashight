# The infrastructure role's trust names this repository.
variable "github_repository" {
  type        = string
  description = "owner/repo permitted to assume the infrastructure role via OIDC."
  default     = "HuyNguyen260398/cashight"
}

data "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"
}
