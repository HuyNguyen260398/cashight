#!/usr/bin/env bash
# Guards which workflow deploys on a push to main. Since the main-domain move
# (docs/superpowers/specs/2026-12-15-cashight-gke-main-domain-design.md) the
# GKE stack is the main app: every merge to main releases it, and v1 deploys
# only when someone dispatches Application Deploy.
#
# Fails (exit 1, naming the file) when:
#   (a) v2-gke-release.yaml's push.branches is not exactly [main];
#   (b) application-deploy.yaml has a pull_request trigger, or lacks
#       workflow_dispatch;
#   (c) any other workflow has a push trigger on main.
# Needs yq (mikefarah, v4).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

gke=.github/workflows/v2-gke-release.yaml
v1=.github/workflows/application-deploy.yaml

[ "$(yq -o=json -I=0 '.on.push.branches' "$gke")" = '["main"]' ] ||
  fail "$gke: push.branches must be exactly [main]"

[ "$(yq '.on | has("pull_request")' "$v1")" = false ] ||
  fail "$v1: must not trigger on pull_request (v1 deploys by dispatch only)"
[ "$(yq '.on | has("workflow_dispatch")' "$v1")" = true ] ||
  fail "$v1: must keep workflow_dispatch"

for f in .github/workflows/*.yaml .github/workflows/*.yml; do
  [ -f "$f" ] && [ "$f" != "$gke" ] || continue
  if [ "$(yq '[.on.push.branches // [] | .[] | select(. == "main")] | length' "$f")" != 0 ]; then
    fail "$f: only $gke may run on a push to main"
  fi
done

if [ "$failures" -gt 0 ]; then
  echo "check-release-triggers: $failures problem(s)" >&2
  exit 1
fi
echo "check-release-triggers: OK"
