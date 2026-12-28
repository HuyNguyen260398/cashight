#!/usr/bin/env bash
# Compares the account values committed in deploy/gke with the live Terraform
# outputs: the shared ones in base/ with terraform/data and terraform/gke, and
# one cluster's own four with that cluster (cluster-outputs.sh). A re-created resource (new bucket suffix, new client, new
# role, new IP or certificate map) would otherwise break requests silently.
#
#   check-overlay.sh <cluster_name>
#
# Inputs: `terraform output -json` of each, read live unless
# GKE_DATA_OUTPUTS_JSON / GKE_OUTPUTS_JSON / GKE_CLUSTER_OUTPUTS_JSON name files
# holding them.
# Exit 1 with one FAIL line per differing or missing value.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

[ "$#" -eq 1 ] || {
  echo "usage: $0 <cluster_name>" >&2
  exit 1
}
OVERLAY=deploy/gke/base
CLUSTER=deploy/gke/clusters/$1
[ -d "$CLUSTER" ] || {
  echo "check-overlay: $CLUSTER not found" >&2
  exit 1
}
# The smoke client is the second COGNITO_CLIENT_IDS entry; it belongs to v1's
# Terraform and is checked by scripts/gke/check-manifests.sh.

if [ -n "${GKE_DATA_OUTPUTS_JSON:-}" ]; then
  data=$(cat "$GKE_DATA_OUTPUTS_JSON")
else
  data=$(terraform -chdir=terraform/data output -json)
fi
if [ -n "${GKE_OUTPUTS_JSON:-}" ]; then
  gke=$(cat "$GKE_OUTPUTS_JSON")
else
  gke=$(terraform -chdir=terraform/gke output -json)
fi
if [ -n "${GKE_CLUSTER_OUTPUTS_JSON:-}" ]; then
  cluster=$(cat "$GKE_CLUSTER_OUTPUTS_JSON")
else
  cluster=$(bash scripts/gke/cluster-outputs.sh "$1")
fi

rendered=$(mktemp)
trap 'rm -f "$rendered"' EXIT
kubectl kustomize "$CLUSTER" >"$rendered"
# of <kind> <yq expression>: a value of the one object of that kind.
of() { yq -N -r "select(.kind == \"$1\") | $2" "$rendered"; }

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
  of Deployment ".spec.template.spec.containers[] | select(.name == \"app\") | .env[] | select(.name == \"$1\") | .value"
}

# Shared with v1: terraform/gke/main.tf, shared_*.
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

expect "Deployment AWS_ROLE_ARN" "$(container_env AWS_ROLE_ARN)" "$(out "$cluster" api_role_arn)"
expect "images newName" \
  "$(yq -r '.images[] | select(.name == "cashight-backend") | .newName' "$OVERLAY/kustomization.yaml")" \
  "$(with_suffix "$(out "$gke" artifact_repository)" /cashight-backend)"

expect "Gateway networking.gke.io/certmap" \
  "$(of Gateway '.metadata.annotations["networking.gke.io/certmap"]')" \
  "$(out "$cluster" certificate_map_name)"
expect "Gateway NamedAddress" \
  "$(of Gateway '.spec.addresses[] | select(.type == "NamedAddress") | .value')" \
  "$(out "$cluster" static_ip_name)"
expect "GCPGatewayPolicy sslPolicy" \
  "$(of GCPGatewayPolicy '.spec.default.sslPolicy')" \
  "$(out "$cluster" ssl_policy_name)"
expect "HTTPRoute hostnames" \
  "$(yq -N -r '.spec.hostnames[]' "$OVERLAY/httproute.yaml" | sort -u)" \
  "$(out "$gke" api_hostname)"

if [ "$failures" -gt 0 ]; then
  echo "check-overlay: $failures value(s) differ from Terraform" >&2
  exit 1
fi
echo "check-overlay: PASS ($1)"
