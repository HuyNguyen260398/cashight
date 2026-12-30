#!/usr/bin/env bash
# Tries to reach Argo CD at its public name without signing in, and passes only
# if Google's sign-in (IAP) answers every time
# (docs/superpowers/specs/2026-12-30-argocd-domain-design.md).
#
#   check-argocd-access.sh [address]
#
# With an address it connects there, keeping the name: for a cluster the DNS
# record does not point at yet. Reads only, with no credentials.
#
# Exit 1 with one FAIL line per path that got anything else: an answer from
# Argo CD, an error page, a redirect to another place, or no answer. An error
# page also fails, because it means the request got past the sign-in.
set -euo pipefail

HOST=argocd.cashight.nghuy.link

usage() {
  echo "usage: $0 [address]" >&2
  exit 1
}
[ "$#" -le 1 ] || usage
address=''
if [ "$#" -eq 1 ]; then
  [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || usage
  address=$1
fi

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

# ask <method> <path> [body]: the headers of the answer, or nothing. Never follows a
# redirect: where it leads is what is being checked.
ask() {
  curl --silent --output /dev/null --dump-header - --max-time 15 \
    --retry 2 --retry-connrefused \
    ${address:+--connect-to "$HOST:443:$address:443"} \
    -X "$1" ${3:+--data "$3"} "https://$HOST$2" | tr -d '\r'
}

check() {
  local path=$2 headers status location
  headers=$(ask "$@") || headers=''
  if [ -z "$headers" ]; then
    fail "$path: no answer"
    return
  fi
  status=$(awk '/^HTTP\// { code = $2 } END { print code }' <<<"$headers")
  location=$(sed -nE 's/^[Ll]ocation: *//p' <<<"$headers")
  if ! grep -qiE '^x-goog-iap-generated-response: *true$' <<<"$headers"; then
    fail "$path: $status did not come from Google's sign-in"
  elif [ "$status" = 401 ]; then
    :
  elif [[ "$status" != 302 || "$location" != https://accounts.google.com/* ]]; then
    fail "$path: $status ${location:-without a location}, not Google's sign-in page"
  fi
}

check GET /
check GET /healthz
check GET /api/version
# With a body: Google refuses a POST without a length.
check POST /api/v1/session x=1

if curl --silent --output /dev/null --max-time 5 \
  ${address:+--connect-to "$HOST:80:$address:80"} "http://$HOST/"; then
  fail "port 80 answers; only 443 may be open"
fi

if [ "$failures" -gt 0 ]; then
  echo "check-argocd-access: not proven closed to strangers. What to do: docs/gke.md §9" >&2
  exit 1
fi
echo "check-argocd-access: OK, Google's sign-in guards $HOST${address:+ at $address}"
