#!/usr/bin/env bash
# Tears the GKE stack's cluster/edge root (terraform/v2-gke) down:
#   1. refuse while dns_live is true: the cashight-gcp hostnames would be left
#      pointing at nothing (run the go-live rollback first);
#   2. delete the Gateway, its routes and the Service while the cluster still
#      runs, so GKE's controllers delete the load balancer and the NEGs;
#   3. wait until the static IP is no longer in use and no cashight-api NEG
#      remains (leftovers block the IP and network destroy);
#   4. lift deletion protection (which also lets the web app bucket be
#      emptied), then destroy terraform/v2-gke.
# It never runs Terraform in terraform/v2-gke-data (the data survives any
# rebuild) or terraform/v2-workers, and never touches the shared Google project
# beyond what terraform/v2-gke created.
#
# Needs the same credentials as scripts/v2-gke/apply.sh.
# Test seams (scripts/__tests__/v2-gke-scripts.test.ts): POLL_SECONDS,
# LB_TIMEOUT_SECONDS.
set -euo pipefail

[ "$#" -eq 1 ] && [ "$1" = "destroy cashight-v2-gke" ] || {
  echo 'Refusing: pass the literal argument "destroy cashight-v2-gke".' >&2
  exit 1
}

cd "$(git rev-parse --show-toplevel)"

export AWS_REGION=${AWS_REGION:-ap-southeast-1}
POLL_SECONDS=${POLL_SECONDS:-15}
LB_TIMEOUT_SECONDS=${LB_TIMEOUT_SECONDS:-900}
ROOT=terraform/v2-gke

log() { echo "==> $*"; }
die() {
  echo "teardown: $*" >&2
  exit 1
}

terraform -chdir="$ROOT" init -input=false >/dev/null
out() { terraform -chdir="$ROOT" output -raw "$1"; }

dns_live=$(out dns_live 2>/dev/null) || die "cannot read dns_live from $ROOT's state; is it applied?"
[ "$dns_live" = "false" ] ||
  die "dns_live is '$dns_live': cashight.nghuy.link points at this stack. Take it off DNS (dns_live = false, apply) first."

project=$(out project_id)
cluster=$(out cluster_name)
location=$(out cluster_location)
static_ip=$(out static_ip_name)

if gcloud container clusters get-credentials "$cluster" --location "$location" --project "$project" \
  --dns-endpoint >/dev/null 2>&1 && kubectl get --raw /readyz >/dev/null 2>&1; then
  log "Deleting the Gateway, routes and Service (GKE deletes the load balancer and NEGs)"
  kubectl delete -n cashight --all --ignore-not-found --wait=true --timeout=10m \
    gateways.gateway.networking.k8s.io,httproutes.gateway.networking.k8s.io,gcpgatewaypolicies.networking.gke.io,healthcheckpolicies.networking.gke.io,services
else
  log "No reachable cluster; skipping the in-cluster cleanup"
fi

# Prints what still blocks the destroy, one item per line; nothing when clear.
leftovers() {
  local status
  status=$(gcloud compute addresses describe "$static_ip" --global --project "$project" \
    --format='value(status)' 2>/dev/null || true)
  [ "$status" != "IN_USE" ] || echo "static IP $static_ip is IN_USE"
  gcloud compute network-endpoint-groups list --project "$project" \
    --filter='name~-cashight-cashight-api-' --format='value(name)'
}
log "Waiting for the load balancer and NEGs to disappear"
waited=0
while :; do
  remaining=$(leftovers)
  [ -n "$remaining" ] || break
  if [ "$waited" -ge "$LB_TIMEOUT_SECONDS" ]; then
    echo "teardown: still present after ${LB_TIMEOUT_SECONDS}s:" >&2
    while IFS= read -r item; do echo "  $item" >&2; done <<<"$remaining"
    echo "  Check the Gateway's events (kubectl describe gateway cashight -n cashight), or delete them by hand, then re-run." >&2
    exit 1
  fi
  sleep "$POLL_SECONDS"
  waited=$((waited + (POLL_SECONDS > 0 ? POLL_SECONDS : 1)))
done

plan_dir=$(mktemp -d)
trap 'rm -rf "$plan_dir"' EXIT

log "Lifting deletion protection"
terraform -chdir="$ROOT" plan -input=false -var deletion_protection=false -var dns_live=false \
  -out="$plan_dir/unprotect.tfplan"
terraform -chdir="$ROOT" apply -input=false "$plan_dir/unprotect.tfplan"

log "Destroying $ROOT"
terraform -chdir="$ROOT" plan -destroy -input=false -var deletion_protection=false -var dns_live=false \
  -out="$plan_dir/destroy.tfplan"
terraform -chdir="$ROOT" apply -input=false "$plan_dir/destroy.tfplan"

cat <<DONE
==> Torn down. terraform/v2-gke-data (table, buckets, queues), terraform/v2-workers
    and the Google project $project remain.
    Google keeps a deleted workload identity pool for 30 days, so re-applying
    before then needs it restored and imported first:
      gcloud iam workload-identity-pools undelete github --location=global --project=$project
      gcloud iam workload-identity-pools providers undelete cashight --workload-identity-pool=github --location=global --project=$project
    then terraform import google_iam_workload_identity_pool.github and
    google_iam_workload_identity_pool_provider.cashight.
DONE
