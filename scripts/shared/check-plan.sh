#!/usr/bin/env bash
# Guards the two risky Terraform steps of the GKE main-domain plan
# (docs/superpowers/plans/2026-12-15-cashight-gke-main-domain.md).
#
#   check-plan.sh move   <plan.json>   the shared-resource move: every change
#                                      must be an import with no changes, a
#                                      read or a forget (removed block).
#   check-plan.sh retire <plan.json>   destroying the v1 app root: nothing
#                                      GKE depends on may be deleted.
#
# <plan.json> is `terraform show -json <planfile>`. Exit 0 = pass, 1 = fail
# (one "FAIL: <address> <actions>" line per offender), 2 = usage.
set -euo pipefail
usage() {
  echo "usage: $0 move|retire <plan.json>" >&2
  exit 2
}
[ "$#" -eq 2 ] || usage
mode=$1 plan=$2
[ -f "$plan" ] || {
  echo "check-plan: $plan not found" >&2
  exit 2
}

case $mode in
move)
  filter='.resource_changes[]?
    | select(.change.actions != ["no-op"] and .change.actions != ["read"] and .change.actions != ["forget"])'
  ;;
retire)
  # The resources GKE depends on (spec §2 anti-goals), by type and real name.
  filter='.resource_changes[]?
    | select(.change.actions | index("delete"))
    | select(
        (.type == "aws_dynamodb_table" and .change.before.name == "cashight")
        or (.type == "aws_s3_bucket" and (.change.before.bucket == "cashight-statements" or .change.before.bucket == "cashight-tfstate"))
        or .type == "aws_cognito_user_pool"
        or (.type == "aws_lambda_function" and .change.before.function_name == "cashight-auth-guard")
        or .type == "aws_kms_key")'
  ;;
*) usage ;;
esac

offenders=$(jq -r "$filter | \"FAIL: \\(.address) \\(.change.actions | tojson)\"" "$plan")
if [ -n "$offenders" ]; then
  echo "$offenders" >&2
  exit 1
fi
echo "check-plan $mode: PASS"
