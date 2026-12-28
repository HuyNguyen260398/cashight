# The web app's sign-in client on the shared v1 user pool. v1's clients are
# not edited (main's security hardening keeps other hosts off the prod `spa`
# client). Settings copied from v1's `spa` client (terraform/legacy/cognito.tf on
# main); only the name and the two URL lists differ. Keep in sync.
resource "aws_cognito_user_pool_client" "gcp_spa" {
  name         = "cashight-gcp-spa"
  user_pool_id = local.user_pool_id

  # Public client: the browser SPA uses PKCE, so no secret.
  generate_secret = false

  allowed_oauth_flows                  = ["code"]
  allowed_oauth_flows_user_pool_client = true

  allowed_oauth_scopes = [
    "openid",
    "email",
    "profile",
    "cashight/read",
    "cashight/write",
  ]

  supported_identity_providers = ["COGNITO", "Google"]

  callback_urls = ["https://${local.app_hostname}/auth/callback/"]
  logout_urls   = ["https://${local.app_hostname}/signin/"]

  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true
  access_token_validity         = 1
  id_token_validity             = 1
  refresh_token_validity        = 7

  token_validity_units {
    access_token  = "hours"
    id_token      = "hours"
    refresh_token = "days"
  }

  # No ALLOW_REFRESH_TOKEN_AUTH: it is incompatible with refresh token
  # rotation. The SPA refreshes through /oauth2/token.
  explicit_auth_flows = ["ALLOW_USER_SRP_AUTH"]

  refresh_token_rotation {
    feature                    = "ENABLED"
    retry_grace_period_seconds = 10
  }
}
