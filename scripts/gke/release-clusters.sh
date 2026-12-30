#!/usr/bin/env bash
# Runs one step of a release on every cluster that has a folder in
# deploy/gke/clusters. Called by .github/workflows/gke-release.yaml:
#
#   release-clusters.sh record   <work-dir>  credentials and current revision
#   release-clusters.sh deploy   <work-dir>  apply, then check, one by one
#   release-clusters.sh publish  <work-dir>  record what runs on the branch deploy
#   release-clusters.sh prune    <work-dir>  delete unused release ConfigMaps
#   release-clusters.sh rollback <work-dir>  restore all; always exits 1
#
# A release reaches every cluster or none: `deploy` stops at the first cluster
# that fails, and `rollback` then restores each one that changed. The cluster
# DNS points at goes first, so a bad release never gets past it.
#
# Each cluster has its own <work-dir>/<name>.kubeconfig and <name>.state, so a
# command cannot reach another cluster through a shared current context.
#
# `deploy` reads API_URL and the smoke suite's SMOKE_* variables; it sets the
# scope, the address and the cost check itself. `publish` reads SHA, the released
# commit of main, and what deploy-branch.sh reads.
#
# Test seams (scripts/__tests__/gke-cluster-scripts.test.ts): CLUSTERS_DIR,
# HEALTH_TIMEOUT, STABLE_CHECKS, POLL_SECONDS.
set -euo pipefail

usage() {
  echo "usage: $0 record|deploy|publish|prune|rollback <work-dir>" >&2
  exit 1
}
die() {
  echo "release-clusters: $*" >&2
  exit 1
}
log() { echo "==> $*"; }

[ "$#" -eq 2 ] || usage
command=$1 work=$2
case "$command" in record | deploy | publish | prune | rollback) ;; *) usage ;; esac

cd "$(git rev-parse --show-toplevel)"
CLUSTERS_DIR=${CLUSTERS_DIR:-deploy/gke/clusters}

clusters=()
for folder in "$CLUSTERS_DIR"/*/; do
  [ -d "$folder" ] && clusters+=("$(basename "$folder")")
done
[ "${#clusters[@]}" -gt 0 ] || die "no cluster in $CLUSTERS_DIR"

# on <name> <command...>: runs it against that cluster.
on() {
  local name=$1
  shift
  KUBECONFIG="$work/$name.kubeconfig" "$@"
}

record() {
  mkdir -p "$work"
  local name
  for name in "${clusters[@]}"; do
    log "$name"
    bash scripts/gke/cluster-credentials.sh "$name" "$work/$name.kubeconfig"
    : >"$work/$name.state"
    on "$name" bash scripts/gke/record-revision.sh "$work/$name.state"
  done
}

# The cluster names, the one the API hostname resolves to first. A cluster that
# was never deployed to has no Gateway yet, so it cannot be that one. Before
# go-live there is none, and the folder order stands.
live_first() {
  local host=${API_URL#*://} resolved address name rest=()
  resolved=$(dig +short A "${host%%/*}" 2>/dev/null || true)
  for name in "${clusters[@]}"; do
    address=$(on "$name" kubectl get gateway cashight -n cashight \
      -o jsonpath='{.status.addresses[0].value}' 2>/dev/null || true)
    if [ -n "$address" ] && grep -qxF "$address" <<<"$resolved"; then
      echo "$name"
    else
      rest+=("$name")
    fi
  done
  [ "${#rest[@]}" -eq 0 ] || printf '%s\n' "${rest[@]}"
}

# deploy_one <name> <accept-cached-costs>
deploy_one() {
  local name=$1 cached=$2 connect_to hash
  log "Deploying to $name"
  on "$name" kubectl apply -k "$CLUSTERS_DIR/$name"
  on "$name" kubectl rollout status deployment/cashight-api -n cashight --timeout=5m

  # Empty when the API hostname resolves to this cluster; otherwise its address,
  # which the checks connect to while keeping the hostname.
  connect_to=$(on "$name" bash scripts/gke/api-endpoint.sh "${API_URL#https://}")

  # The newest ReplicaSet's pod-template hash. /health must report it, which
  # proves the load balancer routes to the new pod and not the draining one. A
  # changed route reaches Google's front ends one by one over minutes, so it
  # must report it for a minute in a row (12 x 5 s) before the smoke tests.
  hash=$(on "$name" kubectl get rs -n cashight -l app.kubernetes.io/name=cashight-api -o json |
    jq -r '.items
      | sort_by(.metadata.annotations["deployment.kubernetes.io/revision"] | tonumber)
      | last | .metadata.labels["pod-template-hash"]')
  echo "pod-template-hash $hash on $name" >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
  CONNECT_TO=$connect_to STABLE_CHECKS=${STABLE_CHECKS:-12} \
    bash scripts/gke/wait-revision.sh "$API_URL" "$hash" "${HEALTH_TIMEOUT:-600}"

  SMOKE_SCOPE=api SMOKE_API_CONNECT_TO=$connect_to SMOKE_ACCEPT_CACHED_COSTS=$cached \
    node scripts/smoke-serverless.mjs
  log "$name passed"
}

deploy() {
  : "${API_URL:?API_URL is not set}"
  local name order cached=''
  for name in "${clusters[@]}"; do
    [ -f "$work/$name.state" ] || die "no recorded state for $name; run record first"
  done
  order=$(live_first)
  # Not a pipe or a here-string: a command in the loop could read the list.
  for name in $order; do
    deploy_one "$name" "$cached"
    # The clusters share the cost cache, which this check has just filled.
    cached=true
  done
}

# record_commit <name>: three tries, so one network error does not undo a healthy
# release. If an earlier push did land, the next try finds nothing to change.
record_commit() {
  local name=$1 try
  for try in 1 2 3; do
    [ "$try" = 1 ] || sleep "${POLL_SECONDS:-5}"
    if bash scripts/gke/deploy-branch.sh commit "$name" "$work/$name.yaml" "$SHA"; then return 0; fi
  done
  return 1
}

# All or none, like the release: every cluster is rendered and checked first, and
# a commit that fails takes back the ones before it.
publish() {
  : "${SHA:?SHA is not set}"
  mkdir -p "$work"
  local name before
  for name in "${clusters[@]}"; do
    kubectl kustomize "$CLUSTERS_DIR/$name" >"$work/$name.yaml"
    bash scripts/gke/deploy-branch.sh check "$name" "$work/$name.yaml"
  done
  before=$(bash scripts/gke/deploy-branch.sh head)
  for name in "${clusters[@]}"; do
    log "Recording $name on the branch deploy"
    record_commit "$name" && continue
    if [ -z "$before" ] || ! bash scripts/gke/deploy-branch.sh revert "$before"; then
      echo "release-clusters: deploy still names ${SHA:0:12} if any commit of it landed; this release is rolled back" >&2
    fi
    die "$name was not recorded"
  done
}

prune() {
  local name result=0
  for name in "${clusters[@]}"; do
    log "$name"
    on "$name" bash scripts/gke/prune-config.sh || result=1
  done
  return "$result"
}

rollback() {
  local name
  for name in "${clusters[@]}"; do
    log "$name"
    # Skips a cluster whose revision did not move. Always exits 1.
    on "$name" bash scripts/gke/rollback.sh "$work/$name.state" || true
  done
  return 1
}

"$command"
