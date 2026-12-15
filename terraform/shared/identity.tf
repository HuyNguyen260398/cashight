# Sensitive credentials for Google OAuth IdP (values come from tfvars / CI secrets)
variable "google_oauth_client_id" {
  type        = string
  sensitive   = true
  description = "Google OAuth 2.0 client ID for Cognito federation. Populate via tfvars or CI secret."
  default     = ""
}

variable "google_oauth_client_secret" {
  type        = string
  sensitive   = true
  description = "Google OAuth 2.0 client secret for Cognito federation. Populate via tfvars or CI secret."
  default     = ""
}

resource "aws_cognito_user_pool" "users" {
  name = "${var.project_name}-users"

  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  # MFA is off: the owner no longer wants TOTP on native sign-in. Access stays
  # gated by the admin-only native user, the 12-char password policy, and the
  # ALLOWED_EMAIL auth-guard. Google sign-ins rely on Google 2-Step Verification.
  mfa_configuration   = "OFF"
  deletion_protection = "ACTIVE"

  # Native users are created by an admin only; the public SignUp API is closed.
  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  password_policy {
    minimum_length    = 12
    require_lowercase = true
    require_uppercase = true
    require_numbers   = true
    require_symbols   = true
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  # SEC-003: auth-guard enforces ALLOWED_EMAIL before each token issuance and
  # at sign-up (pre_sign_up) — Google federation and, as defence in depth,
  # native self-sign-up (which admin_create_user_config already blocks).
  lambda_config {
    pre_token_generation = aws_lambda_alias.auth_guard_live.arn
    pre_sign_up          = aws_lambda_alias.auth_guard_live.arn
  }

  tags = {
    Project = var.project_name
    Purpose = "App user authentication"
  }

  # Shared with GKE: never destroyed (spec §2).
  lifecycle {
    prevent_destroy = true
  }
}

# Hosted-UI domain. The prefix must be globally unique within the region.
resource "aws_cognito_user_pool_domain" "users" {
  domain       = "${var.project_name}-${var.bucket_suffix}"
  user_pool_id = aws_cognito_user_pool.users.id
}

resource "aws_cognito_resource_server" "cashight" {
  user_pool_id = aws_cognito_user_pool.users.id
  identifier   = "cashight"
  name         = "Cashight API"

  scope {
    scope_name        = "read"
    scope_description = "Read statements and dashboard data"
  }

  scope {
    scope_name        = "write"
    scope_description = "Upload statements and modify data"
  }
}

resource "aws_cognito_identity_provider" "google" {
  user_pool_id  = aws_cognito_user_pool.users.id
  provider_name = "Google"
  provider_type = "Google"

  # Cognito computes the endpoint metadata below for provider_type = "Google"
  # and returns it on read. Declaring only client_id/client_secret/scopes made
  # every plan show a diff that nulled all six, so they are pinned here to match
  # what Cognito actually stores. Terraform cannot mark them computed, so the
  # choice is to declare them or to ignore_changes the whole map — declaring is
  # preferred, since it keeps the config a faithful description of the resource.
  provider_details = {
    client_id                     = var.google_oauth_client_id
    client_secret                 = var.google_oauth_client_secret
    authorize_scopes              = "openid email profile"
    attributes_url                = "https://people.googleapis.com/v1/people/me?personFields="
    attributes_url_add_attributes = "true"
    authorize_url                 = "https://accounts.google.com/o/oauth2/v2/auth"
    oidc_issuer                   = "https://accounts.google.com"
    token_request_method          = "POST"
    token_url                     = "https://www.googleapis.com/oauth2/v4/token"
  }

  attribute_mapping = {
    email          = "email"
    username       = "sub"
    email_verified = "email_verified"
  }
}

resource "aws_cognito_user_pool_client" "dev" {
  name         = "${var.project_name}-dev"
  user_pool_id = aws_cognito_user_pool.users.id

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

  callback_urls = ["http://localhost:3000/auth/callback/"]
  logout_urls   = ["http://localhost:3000/signin/"]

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

  explicit_auth_flows = ["ALLOW_USER_SRP_AUTH"]

  refresh_token_rotation {
    feature                    = "ENABLED"
    retry_grace_period_seconds = 10
  }

  depends_on = [
    aws_cognito_resource_server.cashight,
    aws_cognito_identity_provider.google,
  ]

  # Not returned by the AWS API, so unknown after import (plan Task 2).
  lifecycle {
    ignore_changes = [generate_secret, token_validity_units]
  }
}

# ── Smoke-test machine client ────────────────────────────────────────────────
# Deployment verification needs a token the API accepts, and the API requires
# the cashight/* scopes. Cognito only puts custom scopes on tokens issued
# through an OAuth flow: AdminInitiateAuth and the SRP/password flows return
# `aws.cognito.signin.user.admin` alone, which authorizeRequest rejects. Client
# credentials is therefore the only flow that yields a usable token without a
# browser, and it needs no user password stored anywhere.
#
# This client can only mint tokens for itself. It has no explicit_auth_flows,
# so it cannot authenticate a user, and no callback URLs, so it cannot take
# part in a browser sign-in.
resource "aws_cognito_user_pool_client" "smoke" {
  name         = "${var.project_name}-smoke"
  user_pool_id = aws_cognito_user_pool.users.id

  generate_secret = true

  allowed_oauth_flows                  = ["client_credentials"]
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_scopes                 = ["cashight/read", "cashight/write"]

  enable_token_revocation = true
  access_token_validity   = 1

  token_validity_units {
    access_token = "hours"
  }

  depends_on = [aws_cognito_resource_server.cashight]

  # Not returned by the AWS API, so unknown after import (plan Task 2).
  lifecycle {
    ignore_changes = [generate_secret, token_validity_units]
  }
}

# The API authorises on an AUTHZ record keyed by the token's `sub`, which for a
# client-credentials token is the client id. auth-guard only writes these for
# human sign-ins, so the machine client needs its own record or every smoke
# request returns 403. authProvider is COGNITO because the token is issued by
# the pool itself — this is what lets the Cost Explorer checks run.
resource "aws_dynamodb_table_item" "smoke_authorization" {
  table_name = aws_dynamodb_table.cashight.name
  hash_key   = aws_dynamodb_table.cashight.hash_key
  range_key  = aws_dynamodb_table.cashight.range_key

  item = jsonencode({
    PK           = { S = "AUTHZ#${aws_cognito_user_pool_client.smoke.id}" }
    SK           = { S = "PROFILE" }
    active       = { BOOL = true }
    workspaceId  = { S = "primary" }
    authProvider = { S = "COGNITO" }
    createdAt    = { S = "2026-08-15T00:00:00.000Z" }
    updatedAt    = { S = "2026-08-15T00:00:00.000Z" }
  })
}
