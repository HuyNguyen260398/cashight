#!/usr/bin/env bash
# Checks Argo CD as terraform/cluster/argocd.tf installs it, before it reaches a
# cluster: renders the pinned chart with the committed values and fails when
#   - a container has no CPU or memory request (Autopilot would bill its own,
#     much larger defaults);
#   - a pod has anti-affinity (Autopilot can refuse it below 0.5 CPU);
#   - a cluster-wide role can do more than read, or a cluster-wide binding uses
#     a role that is not in the chart;
#   - something would be reachable from outside the cluster.
# Exit 1 with one FAIL line per problem. Needs helm, yq and jq, and the network.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
ROOT=terraform/cluster
VALUES=${VALUES:-$ROOT/argocd-values.yaml}

version=$(sed -nE 's/^[[:space:]]*argocd_chart_version[[:space:]]*=[[:space:]]*"([^"]+)".*/\1/p' "$ROOT/argocd.tf")
[ -n "$version" ] || {
  echo "FAIL: no argocd_chart_version in $ROOT/argocd.tf" >&2
  exit 1
}

rendered=$(helm template argocd argo-cd --repo https://argoproj.github.io/argo-helm \
  --version "$version" --namespace argocd --values "$VALUES") || {
  echo "FAIL: helm cannot render argo-cd $version" >&2
  exit 1
}

problems=$(yq -N -o=json -I=0 '.' <<<"$rendered" | jq -rs '
  map(select(. != null)) as $all
  | (if ($all | length) == 0 then "the chart renders nothing" else empty end),
    ($all[] | . as $o
      | (.spec.template.spec // empty)
      | ((.initContainers // []) + (.containers // []))[]
      | select((.resources.requests.cpu and .resources.requests.memory) | not)
      | "\($o.kind) \($o.metadata.name): container \(.name) has no CPU or memory request"),
    ($all[] | select(.spec.template.spec.affinity.podAntiAffinity?)
      | "\(.kind) \(.metadata.name) has pod anti-affinity"),
    ($all[] | select(.kind == "ClusterRole")
      | select([.rules[]?.verbs[]] - ["get", "list", "watch"] != [])
      | "ClusterRole \(.metadata.name) can write to the whole cluster"),
    ([$all[] | select(.kind == "ClusterRole") | .metadata.name] as $roles
      | $all[] | select(.kind == "ClusterRoleBinding")
      | select(.roleRef.name as $r | $roles | index($r) | not)
      | "ClusterRoleBinding \(.metadata.name) uses \(.roleRef.name), which is not in the chart"),
    ($all[] | select(.kind == "Service" and (.spec.type // "ClusterIP") != "ClusterIP")
      | "Service \(.metadata.name) is public (\(.spec.type))"),
    ($all[] | select(.kind == "Ingress" or .kind == "HTTPRoute" or .kind == "GRPCRoute" or .kind == "Gateway")
      | "\(.kind) \(.metadata.name) would make Argo CD public")')

if [ -n "$problems" ]; then
  while IFS= read -r problem; do echo "FAIL: $problem" >&2; done <<<"$problems"
  exit 1
fi
echo "check-argocd: OK (argo-cd $version)"
