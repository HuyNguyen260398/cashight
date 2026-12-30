#!/usr/bin/env bash
# Checks Argo CD as terraform/cluster/argocd.tf installs it, before it reaches a
# cluster: renders the pinned chart with the committed values and fails when
#   - a container has no CPU or memory request (Autopilot would bill its own,
#     much larger defaults);
#   - a pod has anti-affinity (Autopilot can refuse it below 0.5 CPU);
#   - a cluster-wide role can do more than read, or a cluster-wide binding uses
#     a role that is not in the chart;
#   - something would be reachable from outside the cluster, other than through
#     charts/argocd-access; and there, when a route leads to a Service that the
#     Google sign-in (IAP) does not guard, or anything but HTTPS on 443 is open.
# Exit 1 with one FAIL line per problem. Needs helm, yq and jq, and the network.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
ROOT=terraform/cluster
VALUES=${VALUES:-$ROOT/argocd-values.yaml}
ACCESS=$ROOT/charts/argocd-access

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

# The entry point is a chart of its own, with made-up values: only its shape
# counts here.
access=$(helm template argocd-access "$ACCESS" --namespace argocd \
  --set hostname=h,addressName=a,certificateMap=c,sslPolicy=t,iap.clientId=i,iap.secretName=s) || {
  echo "FAIL: helm cannot render $ACCESS" >&2
  exit 1
}

access_problems=$(yq -N -o=json -I=0 '.' <<<"$access" | jq -rs '
  map(select(. != null)) as $all
  | [$all[] | select(.kind == "GCPBackendPolicy")
      | select(.spec.default.iap | .enabled == true and (.clientID // "") != "" and (.oauth2ClientSecret.name // "") != "")
      | select(.spec.targetRef.kind == "Service")
      | "\(.metadata.namespace)/\(.spec.targetRef.name)"] as $guarded
  | (if any($all[]; .kind == "HTTPRoute") then empty else "the entry point has no route" end),
    ($all[] | select(.kind == "HTTPRoute") | .metadata.namespace as $ns
      | [.spec.rules[]? | (.backendRefs // [])[] | "\(.namespace // $ns)/\(.name)"] | unique[]
      | select(. as $service | $guarded | index($service) | not)
      | "\(.) is public without the Google sign-in"),
    ($all[] | select(.kind == "Gateway")
      | select(.spec.listeners | length != 1 or .[0].protocol != "HTTPS" or .[0].port != 443
          or .[0].allowedRoutes.namespaces.from != "Same")
      | "Gateway \(.metadata.name) must have one listener, HTTPS on 443, for its own namespace"),
    ($all[] | select(IN(.kind; "Gateway", "HTTPRoute", "GCPGatewayPolicy", "GCPBackendPolicy", "HealthCheckPolicy") | not)
      | "\(.kind) \(.metadata.name) does not belong in the entry point")')

problems=$(printf '%s\n%s' "$problems" "$access_problems" | sed '/^$/d')
if [ -n "$problems" ]; then
  while IFS= read -r problem; do echo "FAIL: $problem" >&2; done <<<"$problems"
  exit 1
fi
echo "check-argocd: OK (argo-cd $version)"
