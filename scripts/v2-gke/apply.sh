#!/usr/bin/env bash
# Applies the GKE stack's cluster/edge root (terraform/v2-gke) from the
# workstation:
#   1. init, plan to a file, apply exactly that plan;
#   2. print the outputs the later steps need;
#   3. fetch kubectl credentials over the DNS-based control-plane endpoint
#      (the IP endpoint is disabled).
# It never runs Terraform in terraform/v2-gke-data (the persistent data plane)
# or terraform/v2-workers. Idempotent. docs/v2-gke.md, "Apply".
#
# Needs: AWS credentials in the environment
#   (eval "$(aws configure export-credentials --format env)"),
# Google Application Default Credentials with quota project `cashight`, and
# terraform/v2-gke/terraform.tfvars (from terraform.tfvars.example).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

export AWS_REGION=${AWS_REGION:-ap-southeast-1}
ROOT=terraform/v2-gke

log() { echo "==> $*"; }
die() {
  echo "apply: $*" >&2
  exit 1
}

[ -f "$ROOT/terraform.tfvars" ] || die "$ROOT/terraform.tfvars is missing; copy terraform.tfvars.example and fill it in"

plan=$(mktemp -t v2-gke-plan.XXXXXX)
trap 'rm -f "$plan"' EXIT

log "Planning $ROOT"
terraform -chdir="$ROOT" init -input=false
terraform -chdir="$ROOT" plan -input=false -out="$plan"

log "Applying the saved plan"
terraform -chdir="$ROOT" apply -input=false "$plan"

out() { terraform -chdir="$ROOT" output -raw "$1"; }

project=$(out project_id)
cluster=$(out cluster_name)
location=$(out cluster_location)

log "Fetching kubectl credentials over the DNS endpoint"
gcloud container clusters get-credentials "$cluster" --location "$location" --project "$project" --dns-endpoint

cat <<NEXT
==> terraform/v2-gke is applied.
  cluster            $cluster ($location, project $project)
  static IP          $(out static_ip_address)
  image repository   $(out artifact_repository)
  web app bucket     $(out frontend_bucket)
  sign-in client     $(out gcp_spa_client_id)
  dns_live           $(out dns_live)
Prove the cross-cloud identity before deploying: bash scripts/v2-gke/prove-identity.sh
NEXT
