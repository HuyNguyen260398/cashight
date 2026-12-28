#!/usr/bin/env bash
# Deletes one GKE cluster and everything in its terraform/cluster state:
#   1. delete-load-balancer.sh, which refuses the live cluster and one a
#      release still deploys to;
#   2. lift deletion protection, in an apply of its own;
#   3. destroy that state. No other state is changed.
# There is no way back but building the cluster again (apply-cluster.sh).
#
#   delete-cluster.sh "destroy <cluster_name>"
#
# Not for cashight-v2-gke, which is part of terraform/gke. Safe to run again
# after a destroy that stopped halfway, and works on a half-built cluster.
#
# Needs the same credentials as scripts/gke/apply.sh. Test seams: those of
# delete-load-balancer.sh.
set -euo pipefail

die() {
  echo "delete-cluster: $*" >&2
  exit 1
}
log() { echo "==> $*"; }

[ "$#" -eq 1 ] && [[ "$1" =~ ^destroy\ (cashight-([a-z0-9]+-)?gke(-[a-z0-9]+)?)$ ]] || {
  echo 'Refusing: pass one literal argument, "destroy <cluster_name>".' >&2
  exit 1
}
name=${BASH_REMATCH[1]}

cd "$(git rev-parse --show-toplevel)"
ROOT=terraform/cluster
[ -f "$ROOT/clusters/$name.tfvars" ] ||
  die "$ROOT/clusters/$name.tfvars not found: $name has no state of its own"

bash scripts/gke/delete-load-balancer.sh "$name"

export AWS_REGION=${AWS_REGION:-ap-southeast-1}
TF_DATA_DIR="$PWD/$ROOT/.terraform-clusters/$name"
export TF_DATA_DIR
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

terraform -chdir="$ROOT" init -input=false -reconfigure \
  -backend-config="key=cashight/cluster/$name/terraform.tfstate" >/dev/null
vars=(-var-file="clusters/$name.tfvars" -var deletion_protection=false)

# Only while the state still holds a protected cluster: after a destroy that
# stopped halfway, this plan would create again what is already gone.
terraform -chdir="$ROOT" show -json >"$work/state.json"
cluster_state() {
  jq -r ".values.root_module.resources[]?
    | select(.address == \"google_container_cluster.this\") | $1" "$work/state.json"
}
if [ "$(cluster_state .values.deletion_protection)" = "true" ]; then
  log "Lifting deletion protection of $name"
  # Terraform marks a cluster whose creation failed, and would replace it here.
  if [ "$(cluster_state '.tainted // false')" = "true" ]; then
    terraform -chdir="$ROOT" untaint google_container_cluster.this
  fi
  # Only the cluster: after a build that stopped halfway, a plan of the whole
  # folder would also create the rest.
  terraform -chdir="$ROOT" plan -input=false "${vars[@]}" -target=google_container_cluster.this -out="$work/unprotect.tfplan"
  terraform -chdir="$ROOT" show -json "$work/unprotect.tfplan" >"$work/unprotect.json"
  changes=$(jq -r '.resource_changes[]? | select(.change.actions != ["no-op"])
    | "\(.change.actions | join(",")) \(.address)"' "$work/unprotect.json")
  [ "$changes" = "update google_container_cluster.this" ] ||
    die "the plan does not just lift the cluster's protection:
$changes"
  terraform -chdir="$ROOT" apply -input=false "$work/unprotect.tfplan"
fi

log "Destroying $name"
terraform -chdir="$ROOT" plan -destroy -input=false "${vars[@]}" -out="$work/destroy.tfplan"
terraform -chdir="$ROOT" apply -input=false "$work/destroy.tfplan"

cat <<DONE
==> $name is deleted. Left to do by pull request:
  - delete $ROOT/clusters/$name.tfvars
  - take $name out of monitored_clusters in terraform/gke
DONE
