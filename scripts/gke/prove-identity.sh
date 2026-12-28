#!/usr/bin/env bash
# Proves the cross-cloud identity of one cluster, before any deploy to it:
#
#   prove-identity.sh <cluster_name>
#
#   1. a Pod using ServiceAccount cashight/cashight-api, with the projected
#      token (audience sts.amazonaws.com) and env of spec §4.3, assumes
#      <cluster_name>-api;
#   2. the same Pod using ServiceAccount `default` is refused (AccessDenied),
#      because the role trusts exactly one subject.
# Exits 0 only when both hold. Creates the namespace and the ServiceAccount
# only if they are missing (before Task 5's Terraform owns them), labelled,
# and deletes what it created, so Task 5's apply finds nothing in its way.
#
# Needs both clouds' credentials. It fetches the cluster's own kubectl
# credentials, so your current context does not matter.
set -euo pipefail

[ "$#" -eq 1 ] || {
  echo "usage: $0 <cluster_name>" >&2
  exit 1
}
CLUSTER=$1

cd "$(git rev-parse --show-toplevel)"

NS=cashight
SA=cashight-api
LABEL=cashight.nghuy.link/created-by=prove-identity
IMAGE=public.ecr.aws/aws-cli/aws-cli:latest
TIMEOUT=${TIMEOUT:-600}

log() { echo "==> $*"; }
die() {
  echo "prove-identity: $*" >&2
  exit 1
}

role_arn=$(bash scripts/gke/cluster-outputs.sh "$CLUSTER" | jq -r .api_role_arn.value)
[[ $role_arn == arn:aws:iam::*:role/"$CLUSTER"-api ]] || die "unexpected role ARN: $role_arn"

KUBECONFIG=$(mktemp)
export KUBECONFIG
bash scripts/gke/cluster-credentials.sh "$CLUSTER" "$KUBECONFIG"

created_ns=false
created_sa=false
pods=()

cleanup() {
  for pod in "${pods[@]}"; do
    kubectl delete pod "$pod" -n "$NS" --ignore-not-found --wait=false >/dev/null || true
  done
  if $created_sa; then
    kubectl delete serviceaccount "$SA" -n "$NS" --ignore-not-found >/dev/null || true
  fi
  if $created_ns; then
    kubectl delete namespace "$NS" --ignore-not-found --wait=false >/dev/null || true
  fi
}
trap 'cleanup; rm -f "$KUBECONFIG"' EXIT

if ! kubectl get namespace "$NS" >/dev/null 2>&1; then
  log "Creating namespace $NS (temporary; Task 5's Terraform owns it)"
  kubectl create namespace "$NS" >/dev/null
  kubectl label namespace "$NS" "$LABEL" >/dev/null
  created_ns=true
fi

if ! kubectl get serviceaccount "$SA" -n "$NS" >/dev/null 2>&1; then
  log "Creating ServiceAccount $NS/$SA (temporary)"
  kubectl create serviceaccount "$SA" -n "$NS" >/dev/null
  kubectl label serviceaccount "$SA" -n "$NS" "$LABEL" >/dev/null
  created_sa=true
fi

# run_probe <service-account> <pod>: runs aws sts get-caller-identity as that
# ServiceAccount; prints the pod's output; returns the pod's success. Called
# in a command substitution (a subshell), so the caller records the pod name
# for cleanup.
run_probe() {
  local sa=$1 pod=$2 phase deadline

  kubectl apply -n "$NS" -f - >/dev/null <<YAML
apiVersion: v1
kind: Pod
metadata:
  name: $pod
  labels:
    cashight.nghuy.link/created-by: prove-identity
spec:
  serviceAccountName: $sa
  automountServiceAccountToken: false
  restartPolicy: Never
  nodeSelector:
    kubernetes.io/arch: amd64
  containers:
    - name: aws
      image: $IMAGE
      args: ["sts", "get-caller-identity", "--query", "Arn", "--output", "text"]
      env:
        - name: AWS_ROLE_ARN
          value: $role_arn
        - name: AWS_WEB_IDENTITY_TOKEN_FILE
          value: /var/run/secrets/aws-iam-token/serviceaccount/token
        - name: AWS_REGION
          value: ap-southeast-1
        - name: AWS_STS_REGIONAL_ENDPOINTS
          value: regional
      resources:
        requests: { cpu: 250m, memory: 256Mi }
        limits: { cpu: 250m, memory: 256Mi }
      volumeMounts:
        - name: aws-iam-token
          mountPath: /var/run/secrets/aws-iam-token/serviceaccount
          readOnly: true
  volumes:
    - name: aws-iam-token
      projected:
        sources:
          - serviceAccountToken:
              audience: sts.amazonaws.com
              expirationSeconds: 3600
              path: token
YAML

  # Autopilot may add a node first, so this can take a few minutes.
  deadline=$((SECONDS + TIMEOUT))
  while :; do
    phase=$(kubectl get pod "$pod" -n "$NS" -o jsonpath='{.status.phase}')
    case $phase in
    Succeeded | Failed) break ;;
    esac
    ((SECONDS < deadline)) || die "pod $pod still $phase after ${TIMEOUT}s"
    sleep 5
  done

  kubectl logs "$pod" -n "$NS"
  [ "$phase" = Succeeded ]
}

allowed_pod="prove-identity-allowed-$RANDOM"
denied_pod="prove-identity-default-$RANDOM"
pods=("$allowed_pod" "$denied_pod")

log "As $NS/$SA: expect assumed-role/$CLUSTER-api"
if ! allowed=$(run_probe "$SA" "$allowed_pod" 2>&1); then
  die "the cashight-api pod could not assume the role:
$allowed"
fi
echo "$allowed"
[[ $allowed == arn:aws:sts::*:assumed-role/"$CLUSTER"-api/* ]] || die "unexpected identity: $allowed"

log "As $NS/default: expect AccessDenied"
if denied=$(run_probe default "$denied_pod" 2>&1); then
  die "the default ServiceAccount was let in: $denied"
fi
echo "$denied"
grep -q AccessDenied <<<"$denied" || die "the default ServiceAccount failed, but not with AccessDenied"

log "Cross-cloud identity proven: one subject is trusted, others are refused"
