#!/usr/bin/env bash
# Moves api.cashight.nghuy.link to another GKE cluster, or back, and with it
# argocd.cashight.nghuy.link, if that name is live. Only DNS changes; both clusters keep running, and a client moves within the
# record's 60 s TTL.
#   1. refuse unless every precondition holds: releases deploy to the cluster
#      (deploy/gke/clusters), its certificate is ACTIVE, /health answers ok
#      through its address from its newest revision, the latest release on main
#      is green, and every cluster runs the same version;
#   2. plan terraform/gke with the new live_cluster and refuse unless the plan
#      only points those records at that cluster's addresses;
#   3. (--check stops here, changing nothing)
#   4. save live_cluster in terraform.tfvars, so a later apply.sh keeps the
#      switch, and apply the saved plan;
#   5. wait for the zone's nameserver, then the local resolver, and run the
#      smoke suite through DNS (unauthenticated, as go-live.sh does).
#
#   switch-cluster.sh <cluster_name> [--check | --emergency]
#
# Back: the same command with the other cluster's name. If the live cluster is
# the broken one, add --emergency: it does not contact that cluster, and skips
# the release and version checks, which a broken cluster can never pass. The
# checks of the target and of the plan stay.
#
# Needs the same credentials as scripts/gke/apply.sh, plus `gh` (signed in).
# Test seams (scripts/__tests__/gke-cluster-scripts.test.ts): TFVARS,
# CLUSTERS_DIR, POLL_SECONDS, AUTHORITATIVE_TIMEOUT_SECONDS,
# RESOLVER_TIMEOUT_SECONDS.
set -euo pipefail

usage() {
  echo "usage: $0 <cluster_name> [--check | --emergency]" >&2
  exit 1
}
die() {
  echo "switch-cluster: $*" >&2
  exit 1
}
log() { echo "==> $*"; }

[ "$#" -ge 1 ] && [ "$#" -le 2 ] || usage
name=$1
check_only=false
emergency=false
case "${2:-}" in
  "") [ "$#" -eq 1 ] || usage ;;
  --check) check_only=true ;;
  --emergency) emergency=true ;;
  *) usage ;;
esac
[[ "$name" =~ ^cashight-([a-z0-9]+-)?gke(-[a-z0-9]+)?$ ]] || die "'$name' is not a cluster name"

cd "$(git rev-parse --show-toplevel)"

export AWS_REGION=${AWS_REGION:-ap-southeast-1}
ROOT=terraform/gke
TFVARS=${TFVARS:-$ROOT/terraform.tfvars}
CLUSTERS_DIR=${CLUSTERS_DIR:-deploy/gke/clusters}
POLL_SECONDS=${POLL_SECONDS:-10}
AUTHORITATIVE_TIMEOUT_SECONDS=${AUTHORITATIVE_TIMEOUT_SECONDS:-180}
RESOLVER_TIMEOUT_SECONDS=${RESOLVER_TIMEOUT_SECONDS:-300}

ZONE=nghuy.link
APP_HOST=cashight.nghuy.link
API_HOST=api.cashight.nghuy.link
RECORD='aws_route53_record.api[0]'
ARGOCD_RECORD='aws_route53_record.argocd[0]'
ARGOCD_HOST=argocd.cashight.nghuy.link

[ -d "$CLUSTERS_DIR/$name" ] || die "$CLUSTERS_DIR/$name not found: no release deploys to $name"
[ -f "$TFVARS" ] || die "$TFVARS is missing; copy terraform.tfvars.example and fill it in"

terraform -chdir="$ROOT" init -input=false >/dev/null
out() { terraform -chdir="$ROOT" output -raw "$1"; }

live=$(out live_cluster) || die "cannot read $ROOT's live_cluster; is it applied?"
project=$(out project_id)
[ "$(out dns_live)" = "true" ] || die "the stack is not on DNS yet: run scripts/gke/go-live.sh"

saved=$(sed -nE 's/^[[:space:]]*live_cluster[[:space:]]*=[[:space:]]*"([^"]*)".*/\1/p' "$TFVARS")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Both names are already the new one after an apply that failed halfway, so
# only a plan can tell whether every record moved.
if [ "$live" = "$name" ] && [ "$saved" = "$name" ]; then
  terraform -chdir="$ROOT" plan -input=false -var "live_cluster=$name" -out="$work/rerun.tfplan" >/dev/null
  terraform -chdir="$ROOT" show -json "$work/rerun.tfplan" >"$work/rerun.json"
  left=$(jq -r --arg a "$RECORD" --arg b "$ARGOCD_RECORD" '.resource_changes[]?
    | select(.address == $a or .address == $b) | select(.change.actions != ["no-op"]) | .address' "$work/rerun.json")
  if [ -z "$left" ]; then
    log "$name is already the live cluster; nothing to do"
    exit 0
  fi
  log "An earlier switch to $name did not finish; still to move: ${left//$'\n'/, }"
fi

# ── 1. Preconditions ────────────────────────────────────────────────────────

certificate=$name-api

log "API certificate $certificate"
state=$(gcloud certificate-manager certificates describe "$certificate" --location global \
  --project "$project" --format 'value(managed.state)')
[ "$state" = "ACTIVE" ] || die "certificate $certificate is '$state', not ACTIVE"

hint="If $live is broken and users must leave it now, use --emergency."
if [ "$emergency" = "true" ]; then
  log "--emergency: not checking the latest release or any cluster but $name"
  bash scripts/gke/cluster-credentials.sh "$name" "$work/$name.kubeconfig" || die "cannot reach $name"
else
  log "Latest gke-release.yaml run on main"
  last_run=$(gh run list --workflow gke-release.yaml --branch main --limit 1 \
    --json status,conclusion --jq '.[0] | "\(.status) \(.conclusion)"')
  [ "$last_run" = "completed success" ] || die "the latest release run on main is '$last_run', not 'completed success'. $hint"

  log "The version on every cluster"
  versions=''
  for folder in "$CLUSTERS_DIR"/*/; do
    cluster=$(basename "$folder")
    bash scripts/gke/cluster-credentials.sh "$cluster" "$work/$cluster.kubeconfig" ||
      die "cannot reach $cluster. $hint"
    version=$(KUBECONFIG="$work/$cluster.kubeconfig" kubectl get deployment cashight-api -n cashight \
      -o jsonpath='{.spec.template.metadata.annotations.cashight\.nghuy\.link/app-version}') ||
      die "cannot read the version on $cluster. $hint"
    [ -n "$version" ] || die "$cluster has no released version"
    versions+="$version $cluster"$'\n'
  done
  [ "$(printf '%s' "$versions" | cut -d' ' -f1 | sort -u | wc -l)" -eq 1 ] ||
    die "the clusters run different versions. $hint
$versions"
fi

address=$(gcloud compute addresses describe "$name-api" --global --project "$project" --format 'value(address)')
[ -n "$address" ] || die "$name-api has no address"

log "GET /health through $address"
revision=$(KUBECONFIG="$work/$name.kubeconfig" kubectl get rs -n cashight -l app.kubernetes.io/name=cashight-api -o json |
  jq -r '.items
    | sort_by(.metadata.annotations["deployment.kubernetes.io/revision"] | tonumber)
    | last | .metadata.labels["pod-template-hash"]')
health=$(curl -sS --fail --max-time 10 --connect-to "$API_HOST:443:$address:443" "https://$API_HOST/health") ||
  die "https://$API_HOST/health through $address failed"
[ "$(jq -r '"\(.status) \(.revision)"' <<<"$health" 2>/dev/null)" = "ok $revision" ] ||
  die "/health answered '$health', not status ok from revision $revision"

# ── 2. Plan, and check it ───────────────────────────────────────────────────

log "Planning $ROOT with live_cluster=$name"
terraform -chdir="$ROOT" plan -input=false -var "live_cluster=$name" -out="$work/switch.tfplan" >/dev/null
terraform -chdir="$ROOT" show -json "$work/switch.tfplan" >"$work/plan.json"

changes=$(jq -r '.resource_changes[]? | select(.change.actions != ["no-op"])
  | "\(.change.actions | join(",")) \(.address)"' "$work/plan.json")
if [ -z "$changes" ]; then
  # Fine only when the record is there already and just the file is behind.
  [ "$live" = "$name" ] || die "the plan changes nothing, but $live is live"
else
  others=$(grep -vxF -e "update $RECORD" -e "update $ARGOCD_RECORD" <<<"$changes" || true)
  [ -z "$others" ] || die "the plan does more than move the API's record:
$changes"
  target_of() {
    jq -r --arg a "$1" '.resource_changes[] | select(.address == $a) | .change.after.records | join(",")' "$work/plan.json"
  }
  if grep -qxF "update $RECORD" <<<"$changes"; then
    target=$(target_of "$RECORD")
    [ "$target" = "$address" ] || die "the plan points the record at $target, not at $name's address $address"
  else
    # Fine only when an earlier switch stopped between the two.
    [ "$live" = "$name" ] || die "the plan does not move the API's record, but $live is live"
  fi
  if grep -qxF "update $ARGOCD_RECORD" <<<"$changes"; then
    argocd_address=$(gcloud compute addresses describe "$name-argocd" --global --project "$project" --format 'value(address)')
    target=$(target_of "$ARGOCD_RECORD")
    [ -n "$argocd_address" ] && [ "$target" = "$argocd_address" ] ||
      die "the plan points Argo CD's record at $target, not at $name-argocd's address $argocd_address"
    # A warning only: Argo CD must not keep users on a cluster they should leave.
    bash scripts/gke/check-argocd-access.sh "$argocd_address" >/dev/null ||
      echo "WARNING: $ARGOCD_HOST will lead to $name, where Google's sign-in does not answer. If the lines above say 'no answer', it is closed there (argocd_public); otherwise close it: docs/gke.md §9" >&2
  fi
fi

log "$API_HOST: $live -> $name ($address)"
if [ "$check_only" = "true" ]; then
  log "--check: every precondition holds; nothing applied"
  exit 0
fi

# ── 3. Apply ────────────────────────────────────────────────────────────────

if [ -n "$saved" ]; then
  updated=$(sed -E "s/^([[:space:]]*live_cluster[[:space:]]*=).*/\1 \"$name\"/" "$TFVARS")
  printf '%s\n' "$updated" >"$TFVARS"
else
  printf 'live_cluster = "%s"\n' "$name" >>"$TFVARS"
fi
log "Set live_cluster = \"$name\" in $TFVARS"

if [ -n "$changes" ]; then
  log "Applying the saved plan"
  terraform -chdir="$ROOT" apply -input=false "$work/switch.tfplan"
fi

# ── 4. Verify through DNS ───────────────────────────────────────────────────

# wait_for <label> <timeout> <dig args...>
wait_for() {
  local label=$1 timeout=$2 deadline answer
  shift 2
  deadline=$((SECONDS + timeout))
  while :; do
    answer=$(dig +short "$@" A "$API_HOST" || true)
    if grep -qxF "$address" <<<"$answer"; then return; fi
    [ "$SECONDS" -lt "$deadline" ] || die "$label does not resolve $API_HOST to $address after ${timeout}s"
    sleep "$POLL_SECONDS"
  done
}

nameservers=$(dig +short NS "$ZONE")
nameserver=${nameservers%%$'\n'*}
[ -n "$nameserver" ] || die "cannot find a nameserver for $ZONE"
log "Waiting for $nameserver (the zone's nameserver)"
wait_for "the zone's nameserver $nameserver" "$AUTHORITATIVE_TIMEOUT_SECONDS" "@$nameserver"
log "Waiting for the local resolver"
wait_for "the local resolver" "$RESOLVER_TIMEOUT_SECONDS"

log "Smoke tests through DNS"
API_URL="https://$API_HOST" APP_URL="https://$APP_HOST" SMOKE_SCOPE=all node scripts/smoke-serverless.mjs

cat <<NEXT
==> $name is live: https://$API_HOST -> $address
Back: bash scripts/gke/switch-cluster.sh $live
NEXT
