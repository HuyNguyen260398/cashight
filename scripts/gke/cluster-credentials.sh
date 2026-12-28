#!/usr/bin/env bash
# Writes one cluster's kubectl credentials to a file of its own, so a command
# can never reach another cluster through a shared current context. Uses the
# DNS-based control-plane endpoint, the only one.
#
#   cluster-credentials.sh <cluster_name> <kubeconfig-file>
set -euo pipefail

[ "$#" -eq 2 ] || {
  echo "usage: $0 <cluster_name> <kubeconfig-file>" >&2
  exit 1
}
KUBECONFIG=$2 gcloud container clusters get-credentials "$1" \
  --location asia-southeast1 --project cashight --dns-endpoint
