#!/usr/bin/env bash
# First half of deleting a cluster: removes its Argo CD application (or it would
# put everything back), then the Gateway, routes and Service of the API and of
# Argo CD, so that GKE's controllers delete the load balancers, and waits until
# nothing is left that would block deleting their IP addresses and the network.
#
#   delete-load-balancer.sh <cluster_name>
#
# Refuses the live cluster (live_cluster in terraform/gke, or the zone's
# nameserver answering with one of its addresses, the API's or Argo CD's) and one a release still deploys to
# (its folder in deploy/gke/clusters). A lookup that fails also stops it.
# Changes no Terraform state and no other cluster. Safe to run again.
#
# delete-cluster.sh runs this and then destroys the cluster.
#
# Needs the same credentials as scripts/gke/apply.sh.
# Test seams (scripts/__tests__/gke-cluster-scripts.test.ts): CLUSTERS_DIR,
# POLL_SECONDS, LB_TIMEOUT_SECONDS.
set -euo pipefail

die() {
  echo "delete-load-balancer: $*" >&2
  exit 1
}
log() { echo "==> $*"; }

[ "$#" -eq 1 ] || {
  echo "usage: $0 <cluster_name>" >&2
  exit 1
}
name=$1
[[ "$name" =~ ^cashight-([a-z0-9]+-)?gke(-[a-z0-9]+)?$ ]] || die "'$name' is not a cluster name"

cd "$(git rev-parse --show-toplevel)"

export AWS_REGION=${AWS_REGION:-ap-southeast-1}
CLUSTERS_DIR=${CLUSTERS_DIR:-deploy/gke/clusters}
POLL_SECONDS=${POLL_SECONDS:-15}
LB_TIMEOUT_SECONDS=${LB_TIMEOUT_SECONDS:-900}
ROOT=terraform/gke
PROJECT=cashight
ZONE=nghuy.link
API_HOST=api.cashight.nghuy.link
ARGOCD_HOST=argocd.cashight.nghuy.link

# ── Refuse a cluster in use ─────────────────────────────────────────────────

[ ! -e "$CLUSTERS_DIR/$name" ] ||
  die "a release still deploys to $name: remove $CLUSTERS_DIR/$name and merge that first"

terraform -chdir="$ROOT" init -input=false >/dev/null
live=$(terraform -chdir="$ROOT" output -raw live_cluster) || die "cannot read live_cluster from $ROOT"
[ "$live" != "$name" ] || die "$name is the live cluster; switch first: scripts/gke/switch-cluster.sh <other>"
dns_live=$(terraform -chdir="$ROOT" output -raw dns_live) || die "cannot read dns_live from $ROOT"

# "<address> <status>" of the cluster's static IP, or nothing once it is gone.
# `list`, because `describe` fails alike for "not found" and "not allowed".
# static_ip <api|argocd>
static_ip() {
  gcloud compute addresses list --global --project "$PROJECT" \
    --filter "name=$name-$1" --format 'value(address,status)'
}
ip=$(static_ip api) || die "cannot look up the address $name-api"
address=$(awk '{ print $1 }' <<<"$ip")

nameservers=$(dig +short NS "$ZONE") || die "cannot look up the nameservers of $ZONE"
answer=$(dig +short "@${nameservers%%$'\n'*}" A "$API_HOST") || die "the nameserver of $ZONE does not answer"
[ -n "$answer" ] || [ "$dns_live" != "true" ] || die "the nameserver of $ZONE has no address for $API_HOST"
if [ -n "$address" ] && grep -qxF "$address" <<<"$answer"; then
  die "$API_HOST still points at $name ($address)"
fi

# Or the name would lead to whoever gets this address from Google next.
ip=$(static_ip argocd) || die "cannot look up the address $name-argocd"
address=$(awk '{ print $1 }' <<<"$ip")
answer=$(dig +short "@${nameservers%%$'\n'*}" A "$ARGOCD_HOST") || die "the nameserver of $ZONE does not answer"
if [ -n "$address" ] && grep -qxF "$address" <<<"$answer"; then
  die "$ARGOCD_HOST still points at $name ($address); finish the switch: scripts/gke/switch-cluster.sh $live"
fi

# ── Delete the load balancer ────────────────────────────────────────────────

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export KUBECONFIG="$work/kubeconfig"

# Prints what is still there, one item per line; nothing when clear. The
# endpoint groups are named alike on every cluster, so filter by its network.
leftovers() {
  local ip which
  for which in api argocd; do
    ip=$(static_ip "$which") || return 1
    [[ "$ip" != *IN_USE* ]] || echo "static IP $name-$which is IN_USE"
  done
  gcloud compute network-endpoint-groups list --project "$PROJECT" \
    --filter "network~/$name$ AND (name~-cashight-cashight-api- OR name~-argocd-argocd-server-)" --format 'value(name)' || return 1
}

answers() {
  bash scripts/gke/cluster-credentials.sh "$name" "$KUBECONFIG" >/dev/null 2>&1 &&
    kubectl get --raw /readyz >/dev/null 2>&1
}
# More than once: a short network problem here is not a broken cluster.
reachable=false
for try in 1 2 3; do
  [ "$try" = 1 ] || sleep "$POLL_SECONDS"
  if answers; then
    reachable=true
    break
  fi
done

if $reachable; then
  # First, or Argo CD creates the Gateway again while it is being deleted. The
  # application has no finalizer, so deleting it leaves its objects in place.
  argocd=$(kubectl get crd applications.argoproj.io --ignore-not-found -o name) ||
    die "cannot tell whether $name runs Argo CD"
  if [ -n "$argocd" ]; then
    log "Deleting the Argo CD application of $name"
    kubectl delete applications.argoproj.io cashight -n argocd --ignore-not-found --wait=true --timeout=2m ||
      die "the Argo CD application of $name is still there; its Gateway would come back"
  fi
  log "Deleting the Gateway, routes and Service of $name (GKE then deletes the load balancer)"
  kubectl delete -n cashight --all --ignore-not-found --wait=true --timeout=10m \
    gateways.gateway.networking.k8s.io,httproutes.gateway.networking.k8s.io,gcpgatewaypolicies.networking.gke.io,healthcheckpolicies.networking.gke.io,services

  # Argo CD's own entry point (terraform/cluster/argocd_access.tf). The Google
  # sign-in goes only when the load balancer is gone, or Argo CD would be open.
  log "Deleting the entry point of Argo CD on $name"
  kubectl delete -n argocd --all --ignore-not-found --wait=true --timeout=10m \
    gateways.gateway.networking.k8s.io,httproutes.gateway.networking.k8s.io
  kubectl delete -n argocd --all --ignore-not-found --wait=true --timeout=2m \
    gcpbackendpolicies.networking.gke.io,gcpgatewaypolicies.networking.gke.io,healthcheckpolicies.networking.gke.io
  kubectl delete -n argocd --ignore-not-found --wait=true --timeout=5m service argocd-server
else
  # Only the cluster itself removes its load balancers, so waiting is no use.
  remaining=$(leftovers) || die "cannot list what is left of $name"
  [ -z "$remaining" ] || die "$name does not answer, and its load balancers are still there. Nothing was deleted.
$remaining
Check your own network and run this again. If the cluster is really broken, follow docs/runbooks/gke-cluster-lost.md, section 7."
  log "$name does not answer, and has no load balancer left"
fi

log "Waiting until the load balancer and its backends are gone"
deadline=$((SECONDS + LB_TIMEOUT_SECONDS))
while :; do
  remaining=$(leftovers) || die "cannot list what is left of $name"
  [ -n "$remaining" ] || break
  [ "$SECONDS" -lt "$deadline" ] || die "still there after ${LB_TIMEOUT_SECONDS}s:
$remaining
Look at the events of the Gateways (kubectl describe gateway -A), or delete them by hand, then run this again."
  sleep "$POLL_SECONDS"
done
log "The load balancer of $name is gone"
