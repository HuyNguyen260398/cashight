#!/usr/bin/env bash
# Plans and applies one GKE cluster (terraform/cluster).
#
#   apply-cluster.sh <cluster_name> [--plan-only]
#
# <cluster_name> needs a committed terraform/cluster/clusters/<name>.tfvars.
# Each cluster has its own state key and its own Terraform working directory,
# so one cluster's plan can never run against another's state.
#
# Applies the plan it printed, WITHOUT asking: run --plan-only first. Refuses a
# plan that destroys or replaces anything; delete-cluster.sh deletes a cluster.
# Needs both clouds' credentials (docs/gke.md).
set -euo pipefail

usage() {
  echo "usage: $0 <cluster_name> [--plan-only]" >&2
  exit 1
}
die() {
  echo "apply-cluster: $*" >&2
  exit 1
}
log() { echo "==> $*"; }

[ "$#" -ge 1 ] && [ "$#" -le 2 ] || usage
name=$1
plan_only=false
if [ "$#" -eq 2 ]; then
  [ "$2" = "--plan-only" ] || usage
  plan_only=true
fi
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

destroyed=$(jq -r '.resource_changes[]? | select(.change.actions | index("delete")) | .address' "$work/plan.json")
[ -z "$destroyed" ] || die "the plan destroys or replaces:
$destroyed"

if $plan_only; then
  log "--plan-only: nothing applied"
  exit 0
fi

log "Applying the saved plan"
terraform -chdir="$ROOT" apply -input=false "$work/cluster.tfplan"
