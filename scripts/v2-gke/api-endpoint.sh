#!/usr/bin/env bash
# Decides how the release reaches the API on GKE. Waits for the cashight
# Gateway to get its address (the reserved static IP), then:
#   - the API hostname resolves to that address: print nothing (check through
#     DNS, as users do);
#   - it does not (before go-live the record does not exist; DNS may also still
#     point elsewhere): print the bare address, which wait-revision.sh
#     (CONNECT_TO) and smoke-serverless.mjs (SMOKE_API_CONNECT_TO) connect to
#     while keeping the API hostname for TLS and the Host header.
# Exit 1 if the Gateway never gets an address.
#
#   api-endpoint.sh <api-host> [timeout-seconds=600]
#
# Test seam (scripts/__tests__/v2-gke-scripts.test.ts): POLL_SECONDS.
set -euo pipefail

[ "$#" -ge 1 ] && [ "$#" -le 2 ] || {
  echo "usage: $0 <api-host> [timeout-seconds]" >&2
  exit 1
}
api_host=$1 timeout=${2:-600}
poll=${POLL_SECONDS:-10}
deadline=$((SECONDS + timeout))

gateway_address() {
  kubectl get gateway cashight -n cashight \
    -o jsonpath='{.status.addresses[0].value}' 2>/dev/null || true
}

address=$(gateway_address)
until [ -n "$address" ]; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "api-endpoint: the cashight Gateway has no address after ${timeout}s" >&2
    exit 1
  fi
  sleep "$poll"
  address=$(gateway_address)
done

if dig +short A "$api_host" 2>/dev/null | grep -qxF "$address"; then
  echo "api-endpoint: $api_host resolves to $address; checking through DNS" >&2
else
  echo "api-endpoint: $api_host does not resolve to $address yet; connecting to $address directly" >&2
  echo "$address"
fi
