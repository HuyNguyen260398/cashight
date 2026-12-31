#!/usr/bin/env bash
# The only writer of the branch `deploy`, which holds what each cluster runs:
# clusters/<name>/manifests.yaml, finished manifests and nothing else
# (docs/superpowers/specs/2026-12-30-gitops-argocd-design.md).
#
#   deploy-branch.sh head
#       prints the newest commit, or nothing when there is no such branch
#   deploy-branch.sh check <cluster> <manifest-file>
#       says whether `commit` would take the file; changes and prints nothing
#   deploy-branch.sh commit <cluster> <manifest-file> <main-sha>
#       records one cluster's manifests, leaving every other cluster's alone
#   deploy-branch.sh revert <sha>
#       undoes every commit after <sha> with one new commit
#
# The others print the newest commit afterwards, and only that, on stdout. Nothing to
# change means no commit. History only grows: a push that is not a fast-forward
# is rejected and exits 1.
#
# The commits are made from Git objects, with an index of their own: no
# checkout, and nothing of the current branch can end up in them.
# DEPLOY_REMOTE (default origin) is the remote. With GITHUB_TOKEN set, Git signs in
# with it, so the checkout need not keep a token for every other step.
set -euo pipefail

usage() {
  echo "usage: $0 head | check <cluster> <manifest-file> | commit <cluster> <manifest-file> <main-sha> | revert <sha>" >&2
  exit 1
}
die() {
  echo "deploy-branch: $*" >&2
  exit 1
}

REF=refs/heads/deploy
REMOTE=${DEPLOY_REMOTE:-origin}

# Asked for by Git itself, so the token is in no argument, file or address.
if [ -n "${GITHUB_TOKEN:-}" ]; then
  export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper
  # shellcheck disable=SC2016 # expanded by the helper
  export GIT_CONFIG_VALUE_0='!f() { [ "$1" != get ] || printf "username=x-access-token\npassword=%s\n" "$GITHUB_TOKEN"; }; f'
fi

# check_manifest <cluster> <file>: the branch is public and applied as it stands.
check_manifest() {
  local cluster=$1 manifest=$2 images kind
  [[ "$cluster" =~ ^cashight-([a-z0-9]+-)?gke(-[a-z0-9]+)?$ ]] || die "'$cluster' is not a cluster name"
  [ -s "$manifest" ] || die "$manifest is missing or empty"
  ! grep -q 'set-by-cluster' "$manifest" || die "$cluster: a value is still set-by-cluster"
  ! grep -qE '^kind:[[:space:]]*"?Secret"?[[:space:]]*$' "$manifest" || die "$cluster: a Secret must not go to Git"
  images=$(grep -E '^[[:space:]]*(- )?image:' "$manifest") || die "$cluster: no image"
  ! grep -qvE '@sha256:[0-9a-f]{64}"?[[:space:]]*$' <<<"$images" || die "$cluster: an image has no digest"
  # Argo CD removes from the cluster what is no longer here.
  for kind in ConfigMap Deployment GCPGatewayPolicy Gateway HTTPRoute HealthCheckPolicy PodDisruptionBudget Service ServiceAccount; do
    grep -qE "^kind:[[:space:]]*\"?$kind\"?[[:space:]]*\$" "$manifest" || die "$cluster: no $kind"
  done
}

[ "$#" -ge 1 ] || usage
command=$1
shift
case "$command" in
  head) [ "$#" -eq 0 ] || usage ;;
  check)
    [ "$#" -eq 2 ] || usage
    check_manifest "$1" "$2"
    exit 0
    ;;
  commit)
    [ "$#" -eq 3 ] || usage
    cluster=$1 manifest=$2 main=$3
    [[ "$main" =~ ^[0-9a-f]{40}$ ]] || die "'$main' is not a full commit SHA"
    check_manifest "$cluster" "$manifest"
    ;;
  revert)
    [ "$#" -eq 1 ] || usage
    target=$1
    [[ "$target" =~ ^[0-9a-f]{40}$ ]] || die "'$target' is not a full commit SHA"
    ;;
  *) usage ;;
esac

# Fails when the remote does not answer, so that is never read as "no branch".
found=$(git ls-remote "$REMOTE" "$REF")
head=${found%%[[:space:]]*}

if [ "$command" = head ]; then
  [ -z "$head" ] || echo "$head"
  exit 0
fi
[ -z "$head" ] || git fetch --quiet --no-tags "$REMOTE" "$head" >&2

export GIT_AUTHOR_NAME='github-actions[bot]' GIT_COMMITTER_NAME='github-actions[bot]'
export GIT_AUTHOR_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'
export GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL

# publish <tree> <subject>: commits the tree on top of the branch and pushes.
publish() {
  local tree=$1 subject=$2 new body=''
  if [ -n "$head" ] && [ "$tree" = "$(git rev-parse "$head^{tree}")" ]; then
    echo "$head"
    return
  fi
  [ -z "${GITHUB_RUN_ID:-}" ] || body="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
  new=$(git commit-tree "$tree" ${head:+-p "$head"} -m "$subject" ${body:+-m "$body"})
  git push --quiet "$REMOTE" "$new:$REF" >&2 || die "the push to deploy was rejected"
  echo "$new"
}

case "$command" in
  commit)
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    export GIT_INDEX_FILE=$work/index
    [ -z "$head" ] || git read-tree "$head"
    blob=$(git hash-object -w --no-filters -- "$manifest")
    git update-index --add --cacheinfo "100644,$blob,clusters/$cluster/manifests.yaml"
    tree=$(git write-tree)
    publish "$tree" "release($cluster): ${main:0:12}"
    ;;
  revert)
    [ -n "$head" ] || die "there is no branch deploy"
    git merge-base --is-ancestor "$target" "$head" 2>/dev/null || die "$target is not a commit of deploy"
    tree=$(git rev-parse "$target^{tree}")
    publish "$tree" "revert to ${target:0:12}"
    ;;
esac
