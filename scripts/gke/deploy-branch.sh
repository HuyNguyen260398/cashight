#!/usr/bin/env bash
# The only writer of the branch `deploy`, which holds what each cluster runs:
# clusters/<name>/manifests.yaml, finished manifests and nothing else
# (docs/superpowers/specs/2026-12-30-gitops-argocd-design.md).
#
#   deploy-branch.sh head
#       prints the newest commit, or nothing when there is no such branch
#   deploy-branch.sh commit <cluster> <manifest-file> <main-sha>
#       records one cluster's manifests, leaving every other cluster's alone
#   deploy-branch.sh revert <sha>
#       undoes every commit after <sha> with one new commit
#
# Each prints the newest commit afterwards, and only that, on stdout. Nothing to
# change means no commit. History only grows: a push that is not a fast-forward
# is rejected and exits 1.
#
# The commits are made from Git objects, with an index of their own: no
# checkout, and nothing of the current branch can end up in them.
# DEPLOY_REMOTE (default origin) is the remote.
set -euo pipefail

usage() {
  echo "usage: $0 head | commit <cluster> <manifest-file> <main-sha> | revert <sha>" >&2
  exit 1
}
die() {
  echo "deploy-branch: $*" >&2
  exit 1
}

REF=refs/heads/deploy
REMOTE=${DEPLOY_REMOTE:-origin}

[ "$#" -ge 1 ] || usage
command=$1
shift
case "$command" in
  head) [ "$#" -eq 0 ] || usage ;;
  commit)
    [ "$#" -eq 3 ] || usage
    cluster=$1 manifest=$2 main=$3
    [[ "$cluster" =~ ^cashight-([a-z0-9]+-)?gke(-[a-z0-9]+)?$ ]] || die "'$cluster' is not a cluster name"
    [[ "$main" =~ ^[0-9a-f]{40}$ ]] || die "'$main' is not a full commit SHA"
    # The branch is public and is applied as it stands.
    [ -s "$manifest" ] || die "$manifest is missing or empty"
    ! grep -q 'set-by-cluster' "$manifest" || die "$cluster: a value is still set-by-cluster"
    ! grep -qE '^kind:[[:space:]]*"?Secret"?[[:space:]]*$' "$manifest" || die "$cluster: a Secret must not go to Git"
    images=$(grep -E '^[[:space:]]*(- )?image:' "$manifest") || die "$cluster: no image"
    ! grep -qvE '@sha256:[0-9a-f]{64}"?[[:space:]]*$' <<<"$images" || die "$cluster: an image has no digest"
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
