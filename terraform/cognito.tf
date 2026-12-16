# ── Resource server — defines the cashight/* custom scopes ───────────────────

# ── Google Social IdP (federation) ───────────────────────────────────────────
# Apply only after KMS state encryption is active (production environment guard).
# Credentials come from sensitive tfvars / CI secrets — never hardcoded.

# ── SPA public client (PKCE / code flow — no secret) ─────────────────────────
# Production origins only. localhost lives on the separate dev client below.

resource "aws_cognito_user_pool_client" "spa" {
  name         = "${var.project_name}-spa"
  user_pool_id = local.shared.cognito_user_pool_id

  # Public client — browser SPA uses PKCE; no client secret needed or safe here.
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

  callback_urls = [
    "https://cashight.nghuy.link/auth/callback/",
    "https://cashight-old.nghuy.link/auth/callback/",
    "https://${aws_cloudfront_distribution.frontend.domain_name}/auth/callback/",
  ]

  logout_urls = [
    "https://cashight.nghuy.link/signin/",
    "https://cashight-old.nghuy.link/signin/",
    "https://${aws_cloudfront_distribution.frontend.domain_name}/signin/",
  ]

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

  # No ALLOW_REFRESH_TOKEN_AUTH: AWS documents it as incompatible with refresh
  # token rotation. The SPA refreshes through /oauth2/token, which supports it.
  explicit_auth_flows = ["ALLOW_USER_SRP_AUTH"]

  # Every refresh returns a new refresh token and invalidates the old one, so a
  # stolen refresh token stops working once the app refreshes. The grace period
  # covers two tabs refreshing at nearly the same moment.
  refresh_token_rotation {
    feature                    = "ENABLED"
    retry_grace_period_seconds = 10
  }

  # The resource server and Google IdP it references live in terraform/shared,
  # which is applied first.
}

# ── Local-dev public client ──────────────────────────────────────────────────
# Same settings as spa, but redirects only to localhost (docs/local-dev.md).
# Keeping localhost off the production client means a production sign-in can
# never be redirected to a local listener.

# ── Outputs ───────────────────────────────────────────────────────────────────

output "cognito_user_pool_id" {
  value = local.shared.cognito_user_pool_id
}

output "cognito_spa_client_id" {
  value       = aws_cognito_user_pool_client.spa.id
  description = "Public SPA client ID (no secret). Set as NEXT_PUBLIC_COGNITO_CLIENT_ID."
}

output "cognito_dev_client_id" {
  value       = local.shared.cognito_dev_client_id
  description = "Public client for localhost dev. Set as NEXT_PUBLIC_COGNITO_CLIENT_ID in .env.local."
}

# The OIDC issuer NextAuth needs (NOT the Hosted-UI domain).
output "cognito_issuer" {
  value = "https://cognito-idp.${var.region}.amazonaws.com/${local.shared.cognito_user_pool_id}"
}

output "cognito_hosted_ui_domain" {
  value = "https://${local.shared.cognito_domain}.auth.${var.region}.amazoncognito.com"
}

output "cognito_smoke_client_id" {
  value = local.shared.cognito_smoke_client_id
}
