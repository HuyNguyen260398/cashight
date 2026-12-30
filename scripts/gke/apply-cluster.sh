#!/usr/bin/env bash
# Plans and applies one GKE cluster (terraform/cluster).
#
#   apply-cluster.sh <cluster_name> [--plan-only] [--allow-destroy <address>]...
#
# <cluster_name> needs a committed terraform/cluster/clusters/<name>.tfvars.
# Each cluster has its own state key and its own Terraform working directory,
# so one cluster's plan can never run against another's state.
#
# Applies the plan it printed, WITHOUT asking: run --plan-only first. Refuses a
# plan that destroys or replaces anything; delete-cluster.sh deletes a cluster.
# --allow-destroy accepts one exact address inside the cluster, such as
# kubernetes_role_binding_v1.ci_edit, and may be repeated.
# Needs both clouds' credentials (docs/gke.md).
set -euo pipefail

usage() {
  echo "usage: $0 <cluster_name> [--plan-only] [--allow-destroy <address>]..." >&2
  exit 1
}
die() {
  echo "apply-cluster: $*" >&2
  exit 1
}
log() { echo "==> $*"; }

[ "$#" -ge 1 ] || usage
name=$1
shift
plan_only=false
allowed='' # one address per line
while [ "$#" -gt 0 ]; do
  case "$1" in
    --plan-only) plan_only=true ;;
    --allow-destroy)
      [ "$#" -ge 2 ] || usage
      # Only what runs inside the cluster: the cluster, its address and its
      # roles are never destroyed here.
      [[ "$2" =~ ^(helm_release|kubernetes_[a-z0-9_]+)\.[^[:space:]]+$ ]] ||
        die "--allow-destroy takes a helm_release or kubernetes_* address, not '$2'"
      # The API goes with it.
      [ "$2" != kubernetes_namespace_v1.cashight ] || die "--allow-destroy never takes the API's namespace"
      allowed+="$2"$'\n'
      shift
      ;;
    *) usage ;;
  esac
  shift
done
[[ "$name" =~ ^cashight-([a-z0-9]+-)?gke(-[a-z0-9]+)?$ ]] || die "'$name' is not a cluster name"

cd "$(git rev-parse --show-toplevel)"
ROOT=terraform/cluster
[ -f "$ROOT/clusters/$name.tfvars" ] || die "$ROOT/clusters/$name.tfvars not found"

export AWS_REGION=${AWS_REGION:-ap-southeast-1}
TF_DATA_DIR="$PWD/$ROOT/.terraform-clusters/$name"
export TF_DATA_DIR

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

terraform -chdir="$ROOT" init -input=false -reconfigure \
  -backend-config="key=cashight/cluster/$name/terraform.tfstate" >/dev/null

log "Planning $name"
terraform -chdir="$ROOT" plan -input=false -var-file="clusters/$name.tfvars" -out="$work/cluster.tfplan"
terraform -chdir="$ROOT" show -json "$work/cluster.tfplan" >"$work/plan.json"

# In jq alone, so that an error stops the script and is not read as "nothing".
destroyed=$(jq -r --arg allowed "$allowed" '($allowed | split("\n")) as $allow
  | .resource_changes[]? | select(.change.actions | index("delete")) | .address
  | select(. as $address | $allow | index($address) | not)' "$work/plan.json")
[ -z "$destroyed" ] || die "the plan destroys or replaces:
$destroyed"

if $plan_only; then
  log "--plan-only: nothing applied"
  exit 0
fi

log "Applying the saved plan"
terraform -chdir="$ROOT" apply -input=false "$work/cluster.tfplan"
