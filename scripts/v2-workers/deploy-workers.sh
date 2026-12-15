#!/usr/bin/env bash
# Deploys the GKE stack's two worker Lambdas (terraform/v2-workers) and the
# shared auth guard (terraform/shared; the Cognito pool's sign-up and token
# trigger, whose releases moved here from v1's Application Deploy) from
# `pnpm build:lambdas` output:
# for each, upload the zip, publish a version, wait for the update to finish
# and point the `live` alias (what the SQS event source mapping and the Cognito
# triggers call) at it.
#
# Before touching any code it appends `<function>=<live version>` for every
# function to the state file, so a rollback can restore each alias even
# when the deploy stops halfway.
#
#   deploy-workers.sh <dist-lambdas-dir> <state-file>
set -euo pipefail

[ "$#" -eq 2 ] || {
  echo "usage: $0 <dist-lambdas-dir> <state-file>" >&2
  exit 1
}
dist=$1 state=$2

# bundle directory -> function name (terraform/v2-workers/workers.tf,
# terraform/shared/auth_guard.tf)
workers=(
  "parser-worker:cashight-gcp-parser-worker"
  "invoice-parser-worker:cashight-gcp-invoice-parser-worker"
  "auth-guard:cashight-auth-guard"
)

for worker in "${workers[@]}"; do
  bundle=${worker%%:*}
  files=(index.js)
  # pdfjs needs its worker file next to the parser bundles at runtime
  # (CLAUDE.md); the auth guard does not use it.
  case "$bundle" in
    *parser-worker) files+=(pdf.worker.mjs) ;;
  esac
  for file in "${files[@]}"; do
    [ -f "$dist/$bundle/$file" ] || {
      echo "deploy-workers: $dist/$bundle/$file not found; run pnpm build:lambdas" >&2
      exit 1
    }
  done
done

for worker in "${workers[@]}"; do
  function=${worker#*:}
  version=$(aws lambda get-alias --function-name "$function" --name live \
    --query FunctionVersion --output text)
  echo "$function=$version" >>"$state"
  echo "deploy-workers: $function live is version $version"
done

workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT

for worker in "${workers[@]}"; do
  bundle=${worker%%:*} function=${worker#*:}
  zip_file="$workdir/$bundle.zip"
  (cd "$dist/$bundle" && zip -qr "$zip_file" .)
  version=$(aws lambda update-function-code --function-name "$function" \
    --zip-file "fileb://$zip_file" --publish --query Version --output text)
  aws lambda wait function-updated --function-name "$function"
  aws lambda update-alias --function-name "$function" --name live --function-version "$version" >/dev/null
  echo "deploy-workers: $function live -> version $version"
done
