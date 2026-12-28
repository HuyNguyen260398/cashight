#!/usr/bin/env bash
# Puts the GKE stack on DNS: cashight.nghuy.link (web app, CloudFront) and
# api.cashight.nghuy.link (API, the live cluster's static IP). To move the API
# to another cluster later, use switch-cluster.sh.
#   1. refuse unless every precondition holds: the API certificate is ACTIVE,
#      /health answers ok through the static IP, the latest release on
#      main is green, index.html is in the web app bucket, the
#      cashight-gcp-spa client has exactly the two cashight-gcp URLs, and no
#      record for either hostname exists that this stack does not own;
#   2. plan terraform/gke with dns_live=true and refuse unless the plan only
#      creates the hostname records, the uptime check and the alerts, and the
#      cashight-gcp uploads and cost-exports buckets allow exactly the web
#      app's origin (CORS);
#   3. (--check stops here, changing nothing)
#   4. set dns_live = true in terraform.tfvars, so a later apply.sh keeps the
#      records, and apply the saved plan;
#   5. wait for both hostnames at the zone's nameserver, then at the local
#      resolver; run the smoke suite through DNS (unauthenticated: the
#      authenticated checks ran in the release, and a second Cost Explorer
#      refresh within 5 minutes would get CACHE); GET the web app; list the
#      uptime check.
# It never runs Terraform in terraform/data or terraform/workers,
# never calls `gh variable`.
# Rollback: dns_live = false in terraform.tfvars, then scripts/gke/apply.sh.
#
#   go-live.sh [--check]
#
# Needs the same credentials as scripts/gke/apply.sh, plus `gh` (signed in).
# Test seams (scripts/__tests__/gke-scripts.test.ts): TFVARS, POLL_SECONDS,
# AUTHORITATIVE_TIMEOUT_SECONDS, RESOLVER_TIMEOUT_SECONDS.
set -euo pipefail

check_only=false
case "$*" in
  "") ;;
  --check) check_only=true ;;
  *)
    echo "usage: $0 [--check]" >&2
    exit 1
    ;;
esac

cd "$(git rev-parse --show-toplevel)"

export AWS_REGION=${AWS_REGION:-ap-southeast-1}
ROOT=terraform/gke
TFVARS=${TFVARS:-$ROOT/terraform.tfvars}
POLL_SECONDS=${POLL_SECONDS:-10}
AUTHORITATIVE_TIMEOUT_SECONDS=${AUTHORITATIVE_TIMEOUT_SECONDS:-180}
# A resolver that asked for a hostname before it existed may cache the
# negative answer for the zone's SOA negative TTL (Route 53: 900 s).
RESOLVER_TIMEOUT_SECONDS=${RESOLVER_TIMEOUT_SECONDS:-1200}

ZONE=nghuy.link
APP_HOST=cashight.nghuy.link
API_HOST=api.cashight.nghuy.link
APP_ORIGIN=https://$APP_HOST
UPTIME_CHECK=cashight-gcp-api-health
# What the plan may do: create these, nothing else.
ALLOWED_CHANGES='create aws_route53_record.api[0]
create aws_route53_record.app["A"]
create aws_route53_record.app["AAAA"]
create google_monitoring_uptime_check_config.api[0]
create google_monitoring_notification_channel.email[0]
create google_monitoring_alert_policy.api_down[0]
create google_monitoring_alert_policy.gke["pod-restarting"]
create google_monitoring_alert_policy.gke["memory-high"]
create google_monitoring_alert_policy.gke["api-5xx"]'

log() { echo "==> $*"; }
die() {
  echo "go-live: $*" >&2
  exit 1
}

[ -f "$TFVARS" ] || die "$TFVARS is missing; copy terraform.tfvars.example and fill it in"

terraform -chdir="$ROOT" init -input=false >/dev/null
out() { terraform -chdir="$ROOT" output -raw "$1"; }

dns_live=$(out dns_live 2>/dev/null) || die "cannot read $ROOT's outputs; is it applied?"
project=$(out project_id)
live=$(out live_cluster)
# By name: the static_ip_address output is empty until dns_live is true.
address=$(gcloud compute addresses describe "$live-api" --global --project "$project" --format 'value(address)')
[ -n "$address" ] || die "the live cluster $live has no address $live-api"
# The first cluster's certificate has a name of its own.
CERTIFICATE=$live-api
[ "$live" != cashight-v2-gke ] || CERTIFICATE=cashight-v2-gke-api-main
frontend_bucket=$(out frontend_bucket)
pool_id=$(out cognito_user_pool_id)
client_id=$(out gcp_spa_client_id)

# ── 1. Preconditions ────────────────────────────────────────────────────────

log "API certificate $CERTIFICATE"
state=$(gcloud certificate-manager certificates describe "$CERTIFICATE" --location global \
  --project "$project" --format 'value(managed.state)')
[ "$state" = "ACTIVE" ] || die "certificate $CERTIFICATE is '$state', not ACTIVE"

log "GET /health through the static IP $address"
health=$(curl -sS --fail --max-time 10 --connect-to "$API_HOST:443:$address:443" "https://$API_HOST/health") ||
  die "https://$API_HOST/health through $address failed"
[ "$(jq -r '.status // empty' <<<"$health" 2>/dev/null)" = "ok" ] || die "/health answered '$health', not status ok"

log "Latest gke-release.yaml run on main"
last_run=$(gh run list --workflow gke-release.yaml --branch main --limit 1 \
  --json status,conclusion --jq '.[0] | "\(.status) \(.conclusion)"')
[ "$last_run" = "completed success" ] || die "the latest release run on main is '$last_run', not 'completed success'"

log "index.html in $frontend_bucket"
aws s3api head-object --bucket "$frontend_bucket" --key index.html >/dev/null 2>&1 ||
  die "index.html is not in $frontend_bucket; run the release first"

log "Sign-in client cashight-gcp-spa ($client_id)"
urls=$(aws cognito-idp describe-user-pool-client --user-pool-id "$pool_id" --client-id "$client_id" \
  --query 'UserPoolClient.[CallbackURLs, LogoutURLs]' --output json | jq -c .)
expected_urls=$(jq -nc --arg o "$APP_ORIGIN" '[[$o + "/auth/callback/"], [$o + "/signin/"]]')
[ "$urls" = "$expected_urls" ] || die "cashight-gcp-spa has URLs $urls, expected $expected_urls"

if [ "$dns_live" = "true" ]; then
  log "dns_live is already true: the hostname records are this stack's"
else
  log "No other record for $APP_HOST or $API_HOST in $ZONE"
  zone_id=$(aws route53 list-hosted-zones-by-name --dns-name "$ZONE." --max-items 1 \
    --query 'HostedZones[0].Id' --output text)
  foreign=$(aws route53 list-resource-record-sets --hosted-zone-id "$zone_id" \
    --query "ResourceRecordSets[?Name=='$APP_HOST.' || Name=='$API_HOST.'].[Name, Type]" --output text)
  [ -z "$foreign" ] || die "records already exist that this stack does not own, so something else uses the hostname: $foreign"
fi

# ── 2. Plan, and check it ───────────────────────────────────────────────────

plan=$(mktemp -t gke-go-live.XXXXXX)
plan_json=$(mktemp -t gke-go-live-json.XXXXXX)
trap 'rm -f "$plan" "$plan_json"' EXIT

log "Planning $ROOT with dns_live=true"
terraform -chdir="$ROOT" plan -input=false -var dns_live=true -out="$plan" >/dev/null
terraform -chdir="$ROOT" show -json "$plan" >"$plan_json"

changes=$(jq -r '.resource_changes[]? | select(.change.actions != ["no-op"])
  | "\(.change.actions | join(",")) \(.address)"' "$plan_json")
unexpected=$(grep -vxF -f <(printf '%s\n' "$ALLOWED_CHANGES") <<<"$changes" || true)
[ -z "$unexpected" ] || die "the plan does more than create the hostname records, the uptime check and the alerts:
$unexpected"

for output in uploads_bucket cost_exports_bucket; do
  bucket=$(jq -r --arg o "$output" '.planned_values.outputs[$o].value // empty' "$plan_json")
  [ -n "$bucket" ] || die "the plan has no $output output"
  log "CORS on $bucket"
  origins=$(aws s3api get-bucket-cors --bucket "$bucket" --query 'CORSRules[].AllowedOrigins[]' --output json) ||
    die "cannot read the CORS rules of $bucket (none set?)"
  origins=$(jq -c 'unique' <<<"$origins")
  [ "$origins" = "[\"$APP_ORIGIN\"]" ] || die "$bucket allows the origins $origins, expected exactly [\"$APP_ORIGIN\"]"
done

if [ -z "$changes" ]; then
  log "The plan changes nothing: already live"
else
  log "The plan:"
  printf '      %s\n' "${changes//$'\n'/$'\n'      }"
fi

if [ "$check_only" = "true" ]; then
  log "--check: every precondition holds; nothing applied"
  exit 0
fi

# ── 3. Apply ────────────────────────────────────────────────────────────────

if grep -qE '^[[:space:]]*dns_live[[:space:]]*=' "$TFVARS"; then
  updated=$(sed -E 's/^([[:space:]]*dns_live[[:space:]]*=).*/\1 true/' "$TFVARS")
  printf '%s\n' "$updated" >"$TFVARS"
else
  printf 'dns_live = true\n' >>"$TFVARS"
fi
log "Set dns_live = true in $TFVARS"

if [ -n "$changes" ]; then
  log "Applying the saved plan"
  terraform -chdir="$ROOT" apply -input=false "$plan"
fi

# ── 4. Verify through DNS ───────────────────────────────────────────────────

# wait_for <label> <timeout> <dig args...>: until the API resolves to the
# static IP and the web app resolves at all.
wait_for() {
  local label=$1 timeout=$2 deadline
  shift 2
  deadline=$((SECONDS + timeout))
  until dig +short "$@" A "$API_HOST" | grep -qxF "$address" &&
    [ -n "$(dig +short "$@" A "$APP_HOST")" ]; do
    [ "$SECONDS" -lt "$deadline" ] || die "$label does not resolve both hostnames after ${timeout}s"
    sleep "$POLL_SECONDS"
  done
}

nameserver=$(dig +short NS "$ZONE" | head -1)
[ -n "$nameserver" ] || die "cannot find a nameserver for $ZONE"
log "Waiting for $nameserver (the zone's nameserver)"
wait_for "the zone's nameserver $nameserver" "$AUTHORITATIVE_TIMEOUT_SECONDS" "@$nameserver"
log "Waiting for the local resolver (it may hold a cached negative answer for up to 15 minutes)"
wait_for "the local resolver" "$RESOLVER_TIMEOUT_SECONDS"

log "Smoke tests through DNS"
API_URL="https://$API_HOST" APP_URL="$APP_ORIGIN" SMOKE_SCOPE=all node scripts/smoke-serverless.mjs

status=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$APP_ORIGIN/")
[ "$status" = "200" ] || die "$APP_ORIGIN/ answered $status, not 200"

gcloud monitoring uptime list-configs --project "$project" --format 'value(displayName)' |
  grep -qxF "$UPTIME_CHECK" || die "uptime check $UPTIME_CHECK is not listed in project $project"

cat <<NEXT
==> $APP_ORIGIN is live.
  API          https://$API_HOST -> $address
  web app      $APP_ORIGIN (CloudFront)
  uptime check $UPTIME_CHECK
Next: sign in at $APP_ORIGIN and open a statement.
Rollback: set dns_live = false in $TFVARS, then bash scripts/gke/apply.sh
NEXT
