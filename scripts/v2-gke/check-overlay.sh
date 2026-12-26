#!/usr/bin/env bash
# Compares the account values committed in deploy/cashight/overlays/v2-gke
# with the live Terraform outputs of terraform/v2-gke-data and
# terraform/v2-gke. A re-created resource (new bucket suffix, new client, new
# role, new IP or certificate map) would otherwise break requests silently.
#
# Inputs: `terraform output -json` of both roots, read live unless
# GKE_DATA_OUTPUTS_JSON / GKE_OUTPUTS_JSON name files holding them.
# Exit 1 with one FAIL line per differing or missing value.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

OVERLAY=deploy/cashight/overlays/v2-gke
# The smoke client is the second COGNITO_CLIENT_IDS entry; it belongs to v1's
# Terraform and is checked by scripts/platform/check-gke-manifests.sh.

if [ -n "${GKE_DATA_OUTPUTS_JSON:-}" ]; then
  data=$(cat "$GKE_DATA_OUTPUTS_JSON")
else
  data=$(terraform -chdir=terraform/v2-gke-data output -json)
fi
if [ -n "${GKE_OUTPUTS_JSON:-}" ]; then
  gke=$(cat "$GKE_OUTPUTS_JSON")
else
  gke=$(terraform -chdir=terraform/v2-gke output -json)
fi

failures=0
# expect <label> <committed value> <expected value>; an empty expected value
# means the output is missing, which is a failure too.
expect() {
  if [ -z "$3" ]; then
    echo "FAIL: $1: Terraform output missing" >&2
    failures=$((failures + 1))
  elif [ "$2" != "$3" ]; then
    echo "FAIL: $1: committed '$2', Terraform has '$3'" >&2
    failures=$((failures + 1))
  fi
}
out() { jq -r --arg k "$2" '.[$k].value // empty' <<<"$1"; }
# with_prefix <prefix> <value> / with_suffix <value> <suffix>: empty stays
# empty, so a missing output is still reported as missing.
with_prefix() { if [ -n "$2" ]; then echo "$1$2"; fi; }
with_suffix() { if [ -n "$1" ]; then echo "$1$2"; fi; }
env_value() { yq -r ".data.$1" "$OVERLAY/env.yaml"; }
container_env() {
  yq -r ".spec.template.spec.containers[] | select(.name == \"app\") | .env[] | select(.name == \"$1\") | .value" \
    "$OVERLAY/deployment.yaml"
}

# Shared with v1: terraform/v2-gke/main.tf, shared_*.
expect TABLE_NAME "$(env_value TABLE_NAME)" "$(out "$gke" shared_table_name)"
expect STATEMENTS_BUCKET "$(env_value STATEMENTS_BUCKET)" "$(out "$gke" shared_statements_bucket_name)"
expect UPLOAD_BUCKET "$(env_value UPLOAD_BUCKET)" "$(out "$data" uploads_bucket_name)"
expect GCP_BILLING_PROJECT "$(env_value GCP_BILLING_PROJECT)" "$(out "$gke" project_id)"
expect GCP_BILLING_DATASET "$(env_value GCP_BILLING_DATASET)" "$(out "$data" billing_export_dataset_id)"
expect EXPORT_BUCKET "$(env_value EXPORT_BUCKET)" "$(out "$data" cost_exports_bucket_name)"

expect COGNITO_USER_POOL_ID "$(env_value COGNITO_USER_POOL_ID)" "$(out "$gke" cognito_user_pool_id)"
expect "COGNITO_CLIENT_IDS (first, the cashight-gcp-spa client)" \
  "$(env_value COGNITO_CLIENT_IDS | cut -d, -f1)" "$(out "$gke" gcp_spa_client_id)"
expect ALLOWED_ORIGIN "$(env_value ALLOWED_ORIGIN)" "$(with_prefix https:// "$(out "$gke" app_hostname)")"

expect "Deployment AWS_ROLE_ARN" "$(container_env AWS_ROLE_ARN)" "$(out "$gke" api_role_arn)"
expect "images newName" \
  "$(yq -r '.images[] | select(.name == "cashight-backend") | .newName' "$OVERLAY/kustomization.yaml")" \
  "$(with_suffix "$(out "$gke" artifact_repository)" /cashight-backend)"

expect "Gateway networking.gke.io/certmap" \
  "$(yq -r '.metadata.annotations["networking.gke.io/certmap"]' "$OVERLAY/gateway.yaml")" \
  "$(out "$gke" certificate_map_name)"
expect "Gateway NamedAddress" \
  "$(yq -r '.spec.addresses[] | select(.type == "NamedAddress") | .value' "$OVERLAY/gateway.yaml")" \
  "$(out "$gke" static_ip_name)"
expect "GCPGatewayPolicy sslPolicy" \
  "$(yq -r '.spec.default.sslPolicy' "$OVERLAY/gcpgatewaypolicy.yaml")" \
  "$(out "$gke" ssl_policy_name)"
expect "HTTPRoute hostnames" \
  "$(yq -N -r '.spec.hostnames[]' "$OVERLAY/httproute.yaml" | sort -u)" \
  "$(out "$gke" api_hostname)"

if [ "$failures" -gt 0 ]; then
  echo "check-overlay: $failures value(s) differ from Terraform" >&2
  exit 1
fi
echo "check-overlay: PASS"
