#!/usr/bin/env bash
# Prints the Terraform outputs of one cluster as JSON (`terraform output -json`).
# cashight-v2-gke is still part of terraform/gke; every other cluster has its
# own terraform/cluster state (apply-cluster.sh).
#
#   cluster-outputs.sh <cluster_name>
set -euo pipefail

[ "$#" -eq 1 ] || {
  echo "usage: $0 <cluster_name>" >&2
  exit 1
}
name=$1
[[ "$name" =~ ^cashight-([a-z0-9]+-)?gke(-[a-z0-9]+)?$ ]] || {
  echo "cluster-outputs: '$name' is not a cluster name" >&2
  exit 1
}

cd "$(git rev-parse --show-toplevel)"
export AWS_REGION=${AWS_REGION:-ap-southeast-1}

if [ "$name" = cashight-v2-gke ]; then
  terraform -chdir=terraform/gke output -json
  exit 0
fi

ROOT=terraform/cluster
TF_DATA_DIR="$PWD/$ROOT/.terraform-clusters/$name"
export TF_DATA_DIR
terraform -chdir="$ROOT" init -input=false -reconfigure \
  -backend-config="key=cashight/cluster/$name/terraform.tfstate" >/dev/null
terraform -chdir="$ROOT" output -json
