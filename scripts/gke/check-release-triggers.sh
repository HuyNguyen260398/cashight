#!/usr/bin/env bash
# Guards which workflow deploys on a push to main. Since the main-domain move
# (docs/superpowers/specs/2026-12-15-cashight-gke-main-domain-design.md) the
# GKE stack is the main app: every merge to main releases it, and v1 deploys
# only when someone dispatches Application Deploy.
#
# Fails (exit 1, naming the file) when:
#   (a) gke-release.yaml's push.branches is not exactly [main];
#   (b) application-deploy.yaml has a pull_request trigger, or lacks
#       workflow_dispatch;
#   (c) any other workflow has a push trigger on main;
#   (d) a push to the branch deploy, which every release makes, would start any
#       workflow: its push trigger names deploy, uses a wildcard, or has no
#       branch filter.
# Needs yq (mikefarah, v4).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

gke=.github/workflows/gke-release.yaml
v1=.github/workflows/application-deploy.yaml

[ "$(yq -o=json -I=0 '.on.push.branches' "$gke")" = '["main"]' ] ||
  fail "$gke: push.branches must be exactly [main]"

[ "$(yq '.on | has("pull_request")' "$v1")" = false ] ||
  fail "$v1: must not trigger on pull_request (v1 deploys by dispatch only)"
[ "$(yq '.on | has("workflow_dispatch")' "$v1")" = true ] ||
  fail "$v1: must keep workflow_dispatch"

for f in .github/workflows/*.yaml .github/workflows/*.yml; do
  [ -f "$f" ] && [ "$f" != "$gke" ] || continue
  if [ "$(yq '.on' -o=json "$f" | jq '[objects | .push.branches? // [] | .[] | select(. == "main")] | length')" != 0 ]; then
    fail "$f: only $gke may run on a push to main"
  fi
done

for f in .github/workflows/*.yaml .github/workflows/*.yml; do
  [ -f "$f" ] || continue
  # `on` is a name, a list of names or a map; a push filtered by tags alone does
  # not run for branches.
  runs=$(yq -o=json '.on' "$f" | jq '
    if type == "string" then . == "push"
    elif type == "array" then index("push") != null
    elif has("push") | not then false
    else (.push // {})
      | if has("branches") then any(.branches[]; . == "deploy" or test("[*?+\\[!]"))
        elif has("branches-ignore") then (.["branches-ignore"] | index("deploy")) == null
        else (has("tags") or has("tags-ignore")) | not
        end
    end')
  [ "$runs" = false ] || fail "$f: must not run on a push to deploy"
done

if [ "$failures" -gt 0 ]; then
  echo "check-release-triggers: $failures problem(s)" >&2
  exit 1
fi
echo "check-release-triggers: OK"
