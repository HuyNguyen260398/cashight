#!/usr/bin/env bash
# Applies the GKE stack's lasting root (terraform/gke) from the workstation:
#   1. init, plan to a file, apply exactly that plan;
#   2. print the outputs the later steps need;
#   3. fetch the live cluster's kubectl credentials, if it exists yet.
# To move traffic to another cluster, use switch-cluster.sh.
# It never runs Terraform in terraform/cluster (apply-cluster.sh), terraform/data
# (the persistent data plane) or terraform/workers. Idempotent. docs/gke.md, "Apply".
#
# Needs: AWS credentials in the environment
#   (eval "$(aws configure export-credentials --format env)"),
# Google Application Default Credentials with quota project `cashight`, and
# terraform/gke/terraform.tfvars (from terraform.tfvars.example).
# Test seam (scripts/__tests__/gke-cluster-scripts.test.ts): TFVARS.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

export AWS_REGION=${AWS_REGION:-ap-southeast-1}
ROOT=terraform/gke
TFVARS=${TFVARS:-$ROOT/terraform.tfvars}

log() { echo "==> $*"; }
die() {
  echo "apply: $*" >&2
  exit 1
}

[ -f "$TFVARS" ] || die "$TFVARS is missing; copy terraform.tfvars.example and fill it in"
grep -qE '^[[:space:]]*live_cluster[[:space:]]*=' "$TFVARS" ||
  die "$TFVARS does not set live_cluster, the cluster the API's DNS record points at"

plan=$(mktemp -t gke-plan.XXXXXX)
trap 'rm -f "$plan"' EXIT

log "Planning $ROOT"
terraform -chdir="$ROOT" init -input=false
terraform -chdir="$ROOT" plan -input=false -out="$plan"

log "Applying the saved plan"
terraform -chdir="$ROOT" apply -input=false "$plan"

out() { terraform -chdir="$ROOT" output -raw "$1"; }

cluster=$(out live_cluster)
address=$(out static_ip_address 2>/dev/null) || address="none until dns_live is true"

log "Fetching kubectl credentials of $cluster"
if bash scripts/gke/cluster-credentials.sh "$cluster" "${KUBECONFIG:-$HOME/.kube/config}"; then
  next="Before the first release to it: bash scripts/gke/prove-identity.sh $cluster"
else
  next="$cluster is not reachable. If it is not built yet: bash scripts/gke/apply-cluster.sh $cluster --plan-only"
fi

cat <<NEXT
==> terraform/gke is applied.
  live cluster       $cluster
  API address        $address
  image repository   $(out artifact_repository)
  web app bucket     $(out frontend_bucket)
  sign-in client     $(out gcp_spa_client_id)
  dns_live           $(out dns_live)
$next
NEXT
