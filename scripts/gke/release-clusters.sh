#!/usr/bin/env bash
# Runs one step of a release on every cluster that has a folder in
# deploy/gke/clusters. Called by .github/workflows/gke-release.yaml:
#
#   release-clusters.sh record   <work-dir>  credentials, and the head of deploy
#   release-clusters.sh deploy   <work-dir>  commit, wait, check, one by one
#   release-clusters.sh rollback <work-dir>  undo the commits; always exits 1
#
# It changes no cluster itself. It commits a cluster's finished manifests to the
# branch `deploy`, and Argo CD on that cluster applies them
# (docs/superpowers/specs/2026-12-30-gitops-argocd-design.md).
#
# A release reaches every cluster or none: `deploy` stops at the first cluster
# that fails, and `rollback` then goes back on each one that got a commit. The
# cluster DNS points at goes first, so a bad release never gets past it.
#
# Each cluster has its own <work-dir>/<name>.kubeconfig, so a command cannot
# reach another cluster through a shared current context.
#
# `deploy` reads SHA (the released commit of main), API_URL and the smoke
# suite's SMOKE_* variables; it sets the scope, the address and the cost check
# itself. `deploy` and `rollback` push with GITHUB_TOKEN. RELEASE_DRILL=<run-id>
# makes `deploy` fail on purpose once every check has passed, to prove the
# rollback; the annotation it adds makes sure that new pods really roll out.
#
# Test seams (scripts/__tests__/gke-gitops.test.ts): CLUSTERS_DIR,
# ARGOCD_TIMEOUT, HEALTH_TIMEOUT, STABLE_CHECKS, POLL_SECONDS.
set -euo pipefail

usage() {
  echo "usage: $0 record|deploy|rollback <work-dir>" >&2
  exit 1
}
die() {
  echo "release-clusters: $*" >&2
  exit 1
}
log() { echo "==> $*"; }

[ "$#" -eq 2 ] || usage
command=$1 work=$2
case "$command" in record | deploy | rollback) ;; *) usage ;; esac

cd "$(git rev-parse --show-toplevel)"
CLUSTERS_DIR=${CLUSTERS_DIR:-deploy/gke/clusters}

clusters=()
for folder in "$CLUSTERS_DIR"/*/; do
  [ -d "$folder" ] && clusters+=("$(basename "$folder")")
done
[ "${#clusters[@]}" -gt 0 ] || die "no cluster in $CLUSTERS_DIR"

# Only the branch script gets the write token, not the checks that run in between.
token=${GITHUB_TOKEN:-}
unset GITHUB_TOKEN
branch() { GITHUB_TOKEN=$token bash scripts/gke/deploy-branch.sh "$@"; }

# thrice <command...>: so one network error does not decide a release. If an
# earlier push did land, the next try finds nothing to change.
thrice() {
  local try
  for try in 1 2 3; do
    [ "$try" = 1 ] || sleep "${POLL_SECONDS:-5}"
    if "$@"; then return 0; fi
  done
  return 1
}

# on <name> <command...>: runs it against that cluster.
on() {
  local name=$1
  shift
  KUBECONFIG="$work/$name.kubeconfig" "$@"
}

record() {
  mkdir -p "$work"
  local name head
  for name in "${clusters[@]}"; do
    log "$name"
    bash scripts/gke/cluster-credentials.sh "$name" "$work/$name.kubeconfig"
    rm -f "$work/$name.changed"
  done
  head=$(branch head)
  echo "$head" >"$work/deploy.head"
  log "deploy is at ${head:-nothing: no release was ever recorded}"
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

# Every cluster is rendered and checked before the first commit.
render() {
  local name
  for name in "${clusters[@]}"; do
    kubectl kustomize "$CLUSTERS_DIR/$name" >"$work/$name.yaml"
    [ -z "$drill" ] || DRILL=$drill yq -i '
      (select(.kind == "Deployment") | .spec.template.metadata.annotations."cashight.nghuy.link/drill") = strenv(DRILL)
    ' "$work/$name.yaml"
    branch check "$name" "$work/$name.yaml"
  done
}

# Empty when the API hostname resolves to this cluster; otherwise its address,
# which the checks connect to while keeping the hostname.
endpoint() { on "$1" bash scripts/gke/api-endpoint.sh "${API_URL#https://}"; }

# wait_serving <name> <connect-to>: until /health reports the newest
# ReplicaSet's pod-template hash (going back makes the old one the newest
# again), which proves the load balancer routes to those pods and not to the
# draining ones. A changed route reaches Google's front ends one by one over
# minutes, so it must report it for a minute in a row (12 x 5 s).
wait_serving() {
  local name=$1 connect_to=$2 hash
  hash=$(on "$name" kubectl get rs -n cashight -l app.kubernetes.io/name=cashight-api -o json |
    jq -r '.items
      | sort_by(.metadata.annotations["deployment.kubernetes.io/revision"] | tonumber)
      | last | .metadata.labels["pod-template-hash"]') || return 1
  echo "pod-template-hash $hash on $name" >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
  CONNECT_TO=$connect_to STABLE_CHECKS=${STABLE_CHECKS:-12} \
    bash scripts/gke/wait-revision.sh "$API_URL" "$hash" "${HEALTH_TIMEOUT:-600}"
}

# deploy_one <name> <accept-cached-costs>
deploy_one() {
  local name=$1 cached=$2 commit connect_to
  log "Releasing to $name"
  # Before the push: it can land and still report an error.
  : >"$work/$name.changed"
  commit=$(thrice branch commit "$name" "$work/$name.yaml" "$SHA") || die "$name was not committed to deploy"
  on "$name" bash scripts/gke/wait-argocd.sh "$commit" "${ARGOCD_TIMEOUT:-600}"

  connect_to=$(endpoint "$name")
  wait_serving "$name" "$connect_to"
  SMOKE_SCOPE=api SMOKE_API_CONNECT_TO=$connect_to SMOKE_ACCEPT_CACHED_COSTS=$cached \
    node scripts/smoke-serverless.mjs
  log "$name passed"
}

deploy() {
  : "${API_URL:?API_URL is not set}" "${SHA:?SHA is not set}"
  local name order cached='' drill=${RELEASE_DRILL:-}
  [[ "$drill" =~ ^[0-9]*$ ]] || die "RELEASE_DRILL '$drill' is not the number of a run"
  [ -f "$work/deploy.head" ] || die "nothing is recorded; run record first"
  render
  order=$(live_first)
  # Not a pipe or a here-string: a command in the loop could read the list.
  for name in $order; do
    deploy_one "$name" "$cached"
    # The clusters share the cost cache, which this check has just filled.
    cached=true
  done
  [ -z "$drill" ] || die "drill $drill: every check passed; failing on purpose, so that the rollback runs"
}

# went_back <name> <commit>: whether the cluster serves the earlier release.
went_back() {
  local connect_to
  on "$1" bash scripts/gke/wait-argocd.sh "$2" "${ARGOCD_TIMEOUT:-600}" &&
    connect_to=$(endpoint "$1") &&
    wait_serving "$1" "$connect_to"
}

# One commit undoes the release on every cluster. Always fails: so did the
# release.
rollback() {
  local name before commit changed=()
  [ -f "$work/deploy.head" ] || die "nothing was recorded, so nothing was changed"
  for name in "${clusters[@]}"; do
    [ ! -f "$work/$name.changed" ] || changed+=("$name")
  done
  if [ "${#changed[@]}" -eq 0 ]; then
    log "the release failed before it changed a cluster"
    return 1
  fi
  before=$(<"$work/deploy.head")
  [ -n "$before" ] || die "this was the first release ever: there is none to go back to"
  commit=$(thrice branch revert "$before") ||
    die "deploy still names the failed release; go back by hand (docs/gke.md, section 5)"
  for name in "${changed[@]}"; do
    # deploy-branch.sh has fetched the commit.
    if ! git cat-file -e "$before:clusters/$name/manifests.yaml" 2>/dev/null; then
      log "$name had no earlier release; what was applied stays there"
    elif went_back "$name" "$commit"; then
      log "$name runs the earlier release again"
    else
      echo "release-clusters: could not confirm that $name runs the earlier release" >&2
    fi
  done
  return 1
}

"$command"
