#!/usr/bin/env bash
# Points the `live` alias of each worker Lambda, and of the auth guard, back at
# the version deploy-workers.sh noted, then fails the job. Called by
# .github/workflows/gke-release.yaml when a release fails; release-clusters.sh
# has gone back on the clusters by then, or has failed to.
#
# Every alias is tried even when an earlier one errors. Always exits 1.
#
#   rollback.sh <state-file>
set -uo pipefail

[ "$#" -eq 1 ] || {
  echo "usage: $0 <state-file>" >&2
  exit 1
}
state=$1
[ -f "$state" ] || state=/dev/null

log() { echo "rollback: $*"; }

aliases=0
while IFS='=' read -r function version; do
  case "$function" in
    # The parse workers (terraform/workers) and the shared auth guard.
    cashight-gcp-* | cashight-auth-guard) ;;
    *) continue ;;
  esac
  aliases=$((aliases + 1))
  log "pointing $function live back at version $version"
  aws lambda update-alias --function-name "$function" --name live --function-version "$version" >/dev/null ||
    log "could not restore $function live"
done <"$state"
[ "$aliases" -gt 0 ] || log "no recorded Lambda alias versions; skipping alias restore"

log "release failed and was rolled back"
exit 1
