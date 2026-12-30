#!/usr/bin/env bash
# Waits until Argo CD has applied one exact commit of the branch `deploy` to a
# cluster and everything in it is healthy. "Synced and healthy" alone is not
# enough: Argo CD says that of the previous commit until it sees the new one.
#
#   wait-argocd.sh <commit-sha> [timeout-seconds=600]
#
# Uses the current kubeconfig, and only reads. Exit 1 at once when applying this
# commit failed for good (Argo CD has retried by then), or on timeout, naming
# what was seen last. POLL_SECONDS (default 5) is the time between two looks.
set -euo pipefail

usage() {
  echo "usage: $0 <commit-sha> [timeout-seconds]" >&2
  exit 1
}
[ "$#" -ge 1 ] && [ "$#" -le 2 ] || usage
commit=$1 timeout=${2:-600}
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || usage
[[ "$timeout" =~ ^[0-9]+$ ]] || usage
poll=${POLL_SECONDS:-5}

errors=$(mktemp) # apart from the answer: a warning is not JSON
trap 'rm -f "$errors"' EXIT

deadline=$((SECONDS + timeout))
while :; do
  if answer=$(kubectl get applications.argoproj.io cashight -n argocd -o json --request-timeout=15s 2>"$errors") &&
    fields=$(jq -r '.status
      | [.sync.revision, .sync.status, .health.status, .operationState.phase,
         (.operationState.syncResult.revision // .operationState.operation.sync.revision)]
      | map(. // "none") | join(" ")' <<<"$answer" 2>/dev/null); then
    read -r revision sync health phase operation_on <<<"$fields"
    seen="commit $revision, $sync, $health, last operation $phase"
    if [ "$operation_on" = "$commit" ] && [[ "$phase" =~ ^(Failed|Error)$ ]]; then
      echo "wait-argocd: applying $commit ended as $phase: $(jq -r '.status.operationState.message // "no message"' <<<"$answer")" >&2
      exit 1
    fi
    # A failure left here is of another commit: a revert to what is already
    # running starts no operation of its own.
    if [ "$revision" = "$commit" ] && [ "$sync" = Synced ] && [ "$health" = Healthy ] &&
      [[ "$phase" =~ ^(Succeeded|none|Failed|Error)$ ]]; then
      echo "wait-argocd: $commit is applied and healthy"
      exit 0
    fi
  else
    seen="no answer: $(head -c 300 "$errors")"
  fi
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "wait-argocd: $commit was not applied and healthy within ${timeout}s; last seen: $seen" >&2
    exit 1
  fi
  sleep "$poll"
done
