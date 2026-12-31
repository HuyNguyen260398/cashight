#!/usr/bin/env bash
# Guards every cluster in deploy/gke/clusters (the GKE Autopilot API,
# docs/superpowers/specs/2026-12-01-cashight-v2-gke-design.md) before it
# reaches the cluster:
#   - schema (kubeconform, with the Gateway API and GKE policy CRD
#     schemas from the CRDs-catalog, pinned by commit);
#   - exactly the kinds CI's namespace-scoped RBAC can apply
#     (terraform/cluster/kubernetes.tf), and nothing from
#     EKS;
#   - the Deployment's rollout shape, sizing, probes, revision env, Pod
#     Security "restricted" settings and digest-pinned image;
#   - two replicas spread across zones, kept by a PodDisruptionBudget, so a
#     node move or upgrade never takes the API away;
#   - AWS access through a projected token (audience sts.amazonaws.com)
#     exchanged by the SDK, with no auto-mounted Kubernetes API token;
#   - the stack's own data plane (cashight-gcp-*), origin and Cognito clients,
#     and no cashight-v2 resource anywhere;
#   - one origin everywhere: the overlay's ALLOWED_ORIGIN, the HTTPRoute
#     hostname without its leading api., and the release workflow's
#     NEXT_PUBLIC_APP_ORIGIN / NEXT_PUBLIC_API_BASE_URL (main-domain plan
#     Task 8);
#   - the Gateway, the HTTPS route, the HTTP->HTTPS redirect and the
#     /readyz health check.
#   - each cluster's own certificate map, IP address, TLS policy and API role,
#     named after its folder.
# Checks every folder, or only the one OVERLAY names. Exit 1 with one FAIL line
# per problem.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

if [ -z "${OVERLAY:-}" ]; then
  result=0
  found=false
  for folder in deploy/gke/clusters/*/; do
    [ -d "$folder" ] || continue
    found=true
    OVERLAY=${folder%/} bash scripts/gke/check-manifests.sh || result=1
  done
  $found || {
    echo "FAIL: no cluster in deploy/gke/clusters" >&2
    exit 1
  }
  exit "$result"
fi
CLUSTER=$(basename "$OVERLAY")

# datreeio/CRDs-catalog, pinned so a catalog change cannot alter the check.
CRD_CATALOG_COMMIT=a156431e79b70bc42c4a280a90abc1d5f1045e69
CRD_SCHEMAS="https://raw.githubusercontent.com/datreeio/CRDs-catalog/${CRD_CATALOG_COMMIT}/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json"

# The main names since the main-domain cutover; v1 is cashight-old.nghuy.link.
API_HOST=api.cashight.nghuy.link
APP_ORIGIN=https://cashight.nghuy.link
RELEASE_WORKFLOW=${RELEASE_WORKFLOW:-.github/workflows/gke-release.yaml}
# Shared v1 pool clients (not secret). The GKE API accepts its own
# cashight-gcp-spa client (first; compared with Terraform by
# scripts/gke/check-overlay.sh) and the smoke client, never v1's spa.
SMOKE_CLIENT_ID=4qubu4pgbemaq4pi843p3lk1gc
V1_SPA_CLIENT_ID=hov5lam4116ign4rqasg0fr3v

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

if [ ! -d "$OVERLAY" ]; then
  echo "FAIL: $OVERLAY not found" >&2
  exit 1
fi

rendered=$(mktemp)
trap 'rm -f "$rendered"' EXIT
kubectl kustomize "$OVERLAY" >"$rendered"
if grep -q set-by-cluster "$rendered"; then
  fail "$OVERLAY leaves a value set-by-cluster"
fi

# Read from stdin: kubeconform skips a file argument without a .yaml suffix.
kubeconform -strict -summary \
  -schema-location default -schema-location "$CRD_SCHEMAS" \
  <"$rendered" || fail "kubeconform"

docs=$(yq -o=json -I=0 '.' "$rendered" | jq -s '.')

# check <description> <jq expression that must print true>
check() {
  local description=$1 expression=$2
  [ "$(jq -r "$expression" <<<"$docs")" = "true" ] || fail "$description"
}

# Every kind here must be one `kubectl auth can-i --as=<CI SA>` answers yes
# for in namespace cashight (Task 5): ClusterRole edit plus cashight-ci-gateway.
check "kinds are exactly ServiceAccount, ConfigMap, Deployment, PodDisruptionBudget, Service, Gateway, GCPGatewayPolicy, HTTPRoute x2, HealthCheckPolicy" \
  '(map(.kind) | sort) == ["ConfigMap", "Deployment", "GCPGatewayPolicy", "Gateway", "HTTPRoute", "HTTPRoute", "HealthCheckPolicy", "PodDisruptionBudget", "Service", "ServiceAccount"]'
check "every object is in namespace cashight" \
  'all(.[]; .metadata.namespace == "cashight")'
check "no EKS IRSA annotation anywhere" \
  'all(.[]; (.metadata.annotations // {}) | has("eks.amazonaws.com/role-arn") | not)'

# No cashight-v2 resource (table, bucket, origin, role).
if leaked=$(grep -oE 'cashight-v2[-a-z0-9.]*' "$rendered" | sort -u) && [ -n "$leaked" ]; then
  fail "rendered output names cashight-v2 resources: $(tr '\n' ' ' <<<"$leaked")"
fi

deployment='(map(select(.kind == "Deployment" and .metadata.name == "cashight-api")) | first)'
pod="$deployment.spec.template.spec"
app="($pod.containers | map(select(.name == \"app\")) | first)"
envvar() { echo "($app.env // [] | map(select(.name == \"$1\")) | first)"; }

check "exactly one Deployment, cashight-api" \
  "(map(select(.kind == \"Deployment\")) | length) == 1 and $deployment != null"
check "Deployment has replicas: 2" "$deployment.spec.replicas == 2"
check "pods require two nodes and prefer two zones" \
  "$pod.topologySpreadConstraints == [{\"maxSkew\": 1, \"topologyKey\": \"topology.kubernetes.io/zone\", \"whenUnsatisfiable\": \"ScheduleAnyway\", \"labelSelector\": {\"matchLabels\": {\"app.kubernetes.io/name\": \"cashight-api\"}}}, {\"maxSkew\": 1, \"minDomains\": 2, \"topologyKey\": \"kubernetes.io/hostname\", \"whenUnsatisfiable\": \"DoNotSchedule\", \"labelSelector\": {\"matchLabels\": {\"app.kubernetes.io/name\": \"cashight-api\"}}, \"matchLabelKeys\": [\"pod-template-hash\"]}]"
check "rolling update is maxSurge 1, maxUnavailable 0" \
  "$deployment.spec.strategy.type == \"RollingUpdate\" and $deployment.spec.strategy.rollingUpdate == {\"maxSurge\": 1, \"maxUnavailable\": 0}"
# Argo CD starts no other sync, not even the one that goes back, until a stuck
# rollout counts as failed.
check "a stuck rollout fails after 5 minutes (progressDeadlineSeconds)" "$deployment.spec.progressDeadlineSeconds == 300"
check "revisionHistoryLimit is 3" "$deployment.spec.revisionHistoryLimit == 3"
check "pod template carries the cashight.nghuy.link/app-version annotation" \
  "($deployment.spec.template.metadata.annotations[\"cashight.nghuy.link/app-version\"] // \"\") != \"\""
check "container runs the merged entrypoint /app/api-all/index.js" \
  "$app.args == [\"/app/api-all/index.js\"]"
check "requests are cpu 250m, memory 256Mi" \
  "$app.resources.requests == {\"cpu\": \"250m\", \"memory\": \"256Mi\"}"
check "limits are cpu 250m, memory 256Mi" \
  "$app.resources.limits == {\"cpu\": \"250m\", \"memory\": \"256Mi\"}"
check "liveness probe is /healthz" "$app.livenessProbe.httpGet.path == \"/healthz\""
check "readiness probe is /readyz" "$app.readinessProbe.httpGet.path == \"/readyz\""
check "POD_TEMPLATE_HASH comes from the pod-template-hash label" \
  "($(envvar POD_TEMPLATE_HASH) | .valueFrom.fieldRef.fieldPath) == \"metadata.labels['pod-template-hash']\""
check "pod runs on amd64 (the image is built for linux/amd64)" \
  "$pod.nodeSelector == {\"kubernetes.io/arch\": \"amd64\"}"

# AWS web identity: the SDK exchanges a projected token for the API role.
check "service account is cashight-api" "$pod.serviceAccountName == \"cashight-api\""
check "automountServiceAccountToken is false" "$pod.automountServiceAccountToken == false"
check "AWS_ROLE_ARN is the $CLUSTER-api role" \
  "($(envvar AWS_ROLE_ARN) | .value // \"\") | test(\"^arn:aws:iam::[0-9]{12}:role/$CLUSTER-api$\")"
check "AWS_WEB_IDENTITY_TOKEN_FILE is the projected token" \
  "($(envvar AWS_WEB_IDENTITY_TOKEN_FILE) | .value) == \"/var/run/secrets/aws-iam-token/serviceaccount/token\""
check "AWS_REGION is ap-southeast-1" "($(envvar AWS_REGION) | .value) == \"ap-southeast-1\""
check "AWS_STS_REGIONAL_ENDPOINTS is regional" "($(envvar AWS_STS_REGIONAL_ENDPOINTS) | .value) == \"regional\""
check "the token volume projects a service account token for sts.amazonaws.com" \
  "($pod.volumes | map(select(.name == \"aws-iam-token\")) | first | .projected.sources) == [{\"serviceAccountToken\": {\"audience\": \"sts.amazonaws.com\", \"expirationSeconds\": 3600, \"path\": \"token\"}}]"
check "the token volume is mounted read-only where AWS_WEB_IDENTITY_TOKEN_FILE points" \
  "($app.volumeMounts | map(select(.name == \"aws-iam-token\")) | first) == {\"name\": \"aws-iam-token\", \"mountPath\": \"/var/run/secrets/aws-iam-token/serviceaccount\", \"readOnly\": true}"

# Pod Security "restricted".
check "pod runAsNonRoot" "$pod.securityContext.runAsNonRoot == true"
check "pod seccomp RuntimeDefault" "$pod.securityContext.seccompProfile.type == \"RuntimeDefault\""
check "container runAsNonRoot" "$app.securityContext.runAsNonRoot == true"
check "container allowPrivilegeEscalation false" "$app.securityContext.allowPrivilegeEscalation == false"
check "container readOnlyRootFilesystem" "$app.securityContext.readOnlyRootFilesystem == true"
check "container drops ALL capabilities" "$app.securityContext.capabilities.drop == [\"ALL\"]"
check "container seccomp RuntimeDefault" "$app.securityContext.seccompProfile.type == \"RuntimeDefault\""
check "/tmp is an emptyDir" \
  "($app.volumeMounts | map(select(.mountPath == \"/tmp\")) | first | .name) as \$v | ($pod.volumes | map(select(.name == \$v)) | first | has(\"emptyDir\"))"
check "image is the Artifact Registry cashight-backend, pinned by digest" \
  "$app.image | test(\"^asia-southeast1-docker\\\\.pkg\\\\.dev/cashight/cashight/cashight-backend@sha256:[0-9a-f]{64}$\")"

# The committed name is cashight-env; a release may rename it to
# cashight-env-<sha12>.
env='(map(select(.kind == "ConfigMap" and (.metadata.name | test("^cashight-env(-[0-9a-f]{12})?$")))) | first | .data)'
check "the Deployment's envFrom names the overlay's ConfigMap" \
  "(map(select(.kind == \"ConfigMap\")) | map(.metadata.name)) as \$cms | ($app.envFrom | map(.configMapRef.name) | all(. as \$n | \$cms | index(\$n)))"
check "AI_SUMMARY_ENABLED is \"false\"" "$env.AI_SUMMARY_ENABLED == \"false\""
for key in GEMINI_PARAM OTEL_EXPORTER_OTLP_ENDPOINT PARSE_QUEUE_URL INVOICE_PARSE_QUEUE_URL; do
  check "ConfigMap must not set $key" "$env | has(\"$key\") | not"
done
check "ALLOWED_ORIGIN is $APP_ORIGIN" "$env.ALLOWED_ORIGIN == \"$APP_ORIGIN\""
# Statements and invoices are shared with v1 (terraform/gke/main.tf).
check "TABLE_NAME is v1's shared table cashight" "$env.TABLE_NAME == \"cashight\""
check "STATEMENTS_BUCKET is v1's shared bucket cashight-statements" "$env.STATEMENTS_BUCKET == \"cashight-statements\""
check "UPLOAD_BUCKET is a cashight-gcp-uploads- bucket" \
  "($env.UPLOAD_BUCKET // \"\") | test(\"^cashight-gcp-uploads-[0-9]{12}$\")"
check "EXPORT_BUCKET is a cashight-gcp-cost-exports- bucket" \
  "($env.EXPORT_BUCKET // \"\") | test(\"^cashight-gcp-cost-exports-[0-9]{12}$\")"
check "COGNITO_CLIENT_IDS is <gcp spa client>,<smoke client>, without v1's spa client" \
  "($env.COGNITO_CLIENT_IDS // \"\" | split(\",\")) as \$ids | (\$ids | length) == 2 and \$ids[1] == \"$SMOKE_CLIENT_ID\" and \$ids[0] != \"$V1_SPA_CLIENT_ID\" and (\$ids[0] | test(\"^[a-z0-9]{26}$\"))"
check "COGNITO_USER_POOL_ID is set" "($env.COGNITO_USER_POOL_ID // \"\") | test(\"^ap-southeast-1_\")"
check "APP_VERSION is set" "($env.APP_VERSION // \"\") != \"\""

# The global load balancer kept sending requests to a pod for up to 21 s
# after its /readyz turned 503 (release 2026-12-06, LB log statusDetails
# failed_to_connect_to_backend). The pod must keep serving well past that,
# and the kubelet must not kill it before the drain and the hard deadline.
configmap='(map(select(.kind == "ConfigMap")) | first)'
check "pod keeps serving at least 40 s after readiness turns 503 (SHUTDOWN_DELAY_MS)" \
  "($configmap.data.SHUTDOWN_DELAY_MS | tonumber) >= 40000"
check "terminationGracePeriodSeconds covers the drain and the hard deadline plus 10 s" \
  "$pod.terminationGracePeriodSeconds * 1000 >= ($configmap.data.SHUTDOWN_DELAY_MS | tonumber) + ($configmap.data.SHUTDOWN_HARD_DEADLINE_MS | tonumber) + 10000"

pdb='(map(select(.kind == "PodDisruptionBudget" and .metadata.name == "cashight-api")) | first)'
check "PodDisruptionBudget keeps one API pod available" "$pdb.spec.minAvailable == 1"
check "PodDisruptionBudget selects exactly the Deployment's pods" \
  "$pdb.spec.selector as \$sel | $deployment as \$d | \$sel == \$d.spec.selector and (\$d.spec.template.metadata.labels | contains(\$sel.matchLabels))"
check "PodDisruptionBudget lets an unready pod be evicted (a stuck pod never blocks a drain)" \
  "$pdb.spec.unhealthyPodEvictionPolicy == \"AlwaysAllow\""

service='(map(select(.kind == "Service" and .metadata.name == "cashight-api")) | first)'
check "Service cashight-api exposes http 8080" \
  "$service.spec.ports == [{\"name\": \"http\", \"port\": 8080, \"targetPort\": \"http\"}]"
check "Service cashight-api is container-native (NEG) load balanced" \
  "$service.metadata.annotations[\"cloud.google.com/neg\"] == \"{\\\"ingress\\\": true}\""

gateway='(map(select(.kind == "Gateway" and .metadata.name == "cashight")) | first)'
check "Gateway class is gke-l7-global-external-managed" \
  "$gateway.spec.gatewayClassName == \"gke-l7-global-external-managed\""
check "Gateway uses the $CLUSTER certificate map" \
  "$gateway.metadata.annotations[\"networking.gke.io/certmap\"] == \"$CLUSTER\""
check "Gateway uses the reserved address $CLUSTER-api" \
  "$gateway.spec.addresses == [{\"type\": \"NamedAddress\", \"value\": \"$CLUSTER-api\"}]"
check "Gateway listens on http 80 and https 443 only" \
  "($gateway.spec.listeners | map({name, protocol, port}) | sort_by(.port)) == [{\"name\": \"http\", \"protocol\": \"HTTP\", \"port\": 80}, {\"name\": \"https\", \"protocol\": \"HTTPS\", \"port\": 443}]"

gwp='(map(select(.kind == "GCPGatewayPolicy")) | first)'
check "GCPGatewayPolicy puts the TLS 1.2+ policy $CLUSTER-api on the Gateway" \
  "$gwp.spec == {\"default\": {\"sslPolicy\": \"$CLUSTER-api\"}, \"targetRef\": {\"group\": \"gateway.networking.k8s.io\", \"kind\": \"Gateway\", \"name\": \"cashight\"}}"

routes='map(select(.kind == "HTTPRoute"))'
on_listener() { echo "($routes | map(select(.spec.parentRefs == [{\"name\": \"cashight\", \"sectionName\": \"$1\"}])))"; }
check "every HTTPRoute is for $API_HOST only" \
  "$routes | all(.spec.hostnames == [\"$API_HOST\"])"
check "one HTTPRoute on https sends everything to cashight-api:8080" \
  "$(on_listener https) | length == 1 and (.[0].spec.rules == [{\"backendRefs\": [{\"name\": \"cashight-api\", \"port\": 8080}]}])"
check "one HTTPRoute on http answers 301 to https and has no backend" \
  "$(on_listener http) | length == 1 and (.[0].spec.rules == [{\"filters\": [{\"type\": \"RequestRedirect\", \"requestRedirect\": {\"scheme\": \"https\", \"statusCode\": 301}}]}])"

hcp='(map(select(.kind == "HealthCheckPolicy")) | first)'
check "HealthCheckPolicy targets Service cashight-api" \
  "$hcp.spec.targetRef == {\"group\": \"\", \"kind\": \"Service\", \"name\": \"cashight-api\"}"
check "HealthCheckPolicy checks HTTP /readyz on the serving port" \
  "$hcp.spec.default.config.type == \"HTTP\" and $hcp.spec.default.config.httpHealthCheck.requestPath == \"/readyz\" and $hcp.spec.default.config.httpHealthCheck.portSpecification == \"USE_SERVING_PORT\""

# The web app the release builds talks to this API from this origin.
[ "https://${API_HOST#api.}" = "$APP_ORIGIN" ] ||
  fail "the API host $API_HOST without api. is not the app origin $APP_ORIGIN"
release_env() {
  yq -r ".jobs[].steps[] | select(.env.$1 != null) | .env.$1" "$RELEASE_WORKFLOW" | sort -u
}
[ "$(release_env NEXT_PUBLIC_APP_ORIGIN)" = "$APP_ORIGIN" ] ||
  fail "$RELEASE_WORKFLOW builds with NEXT_PUBLIC_APP_ORIGIN '$(release_env NEXT_PUBLIC_APP_ORIGIN)', not $APP_ORIGIN"
[ "$(release_env NEXT_PUBLIC_API_BASE_URL)" = "https://$API_HOST" ] ||
  fail "$RELEASE_WORKFLOW builds with NEXT_PUBLIC_API_BASE_URL '$(release_env NEXT_PUBLIC_API_BASE_URL)', not https://$API_HOST"

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed for $OVERLAY" >&2
  exit 1
fi
echo "OK: $OVERLAY"
