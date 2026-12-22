#!/usr/bin/env bash
# Checks what the extension points for existing clusters render to (docs/specification.md 7.6), with the value set
# tests/chart/extensions.yaml over the production profile: how the settings of a component combine with those for every
# pod and with what the chart sets itself, where containers, variables and volumes of their own land, which Ingresses
# get which annotations, and that labels, digests and further manifests arrive. Each check counts the lines of a
# template's output that match; the value set gives every setting a value of its own, so that a count names exactly one
# place.
# Usage: chart-extensions.sh <helm command>
set -euo pipefail

helm=$1
failed=0

render() {
  # shellcheck disable=SC2086 # the helm command is a word list on purpose
  $helm template nacho .infra --namespace nacho --set checkAPIs=false --values .infra/values-production.yaml \
    --values tests/chart/extensions.yaml "$@"
}
all=$(render)

# expect <count> <description> <fixed string> [template]: the lines of the template's output (or of everything)
# that contain the string.
expect() {
  local want=$1 what=$2 pattern=$3 template=${4:-}
  local output=$all
  if [ -n "$template" ]; then
    output=$(render --show-only "templates/$template")
  fi
  local got
  got=$(grep -c -F -e "$pattern" <<<"$output" || true)
  if [ "$got" != "$want" ]; then
    echo "chart-extensions: $what: $got lines with '$pattern'${template:+ in $template}, want $want" >&2
    failed=1
  fi
}

# nodeSelector: the component's wins key by key, the rest of the one for every pod stays.
expect 1 "api's nodeSelector over the one for every pod" "node.example.com/pool: api-pool" server.yaml
expect 1 "api keeps its own key of nodeSelector" "node.example.com/disk: ssd" server.yaml
expect 2 "realtime and worker keep the nodeSelector for every pod" "node.example.com/pool: apps" server.yaml
expect 1 "clamd's nodeSelector" "node.example.com/pool: scan" clamav.yaml
expect 1 "the media server's nodeSelector" "node.example.com/pool: media" calls.yaml
# tolerations: the component's in addition.
expect 3 "every role keeps the tolerations for every pod" "key: node.example.com/dedicated" server.yaml
expect 1 "api's own toleration" "key: node.example.com/api" server.yaml
expect 1 "the backup store's own toleration" "key: node.example.com/backup" backup.yaml
expect 1 "the media server keeps the tolerations for every pod" "key: node.example.com/dedicated" calls.yaml
# Names from the values that look like numbers stay strings.
numeric=$(render --set-string ingress.className=123 --set-string serviceAccount.name=456)
for name in 'ingressClassName: "123"' 'serviceAccountName: "456"' 'name: "456"'; do
  if ! grep -q -F "$name" <<<"$numeric"; then
    echo "chart-extensions: a name that looks like a number: no '$name'" >&2
    failed=1
  fi
done
# priorityClassName: the component's replaces the one for every pod.
expect 1 "api's priority class" 'priorityClassName: "api-critical"' server.yaml
expect 1 "Keycloak's priority class" 'priorityClassName: "auth-critical"' keycloak.yaml
# Labels: the chart's win over the component's, the component's over those for every pod.
expect 0 "a label of the chart cannot be overridden" "app.kubernetes.io/component: overridden"
expect 1 "api's own pod label" "example.com/tier: api" server.yaml
expect 2 "realtime and worker keep the pod label for every pod" "example.com/tier: backend" server.yaml
expect 1 "the media server's own pod label" "example.com/tier: media" calls.yaml
expect 1 "api's own pod annotation" 'example.com/scrape: "true"' server.yaml
expect 2 "realtime and worker keep the pod annotation for every pod" 'example.com/scrape: "false"' server.yaml
expect 1 "the media server keeps the pod annotation for every pod" 'example.com/scrape: "false"' calls.yaml
# affinity: a key of the component's replaces the chart's under the same key, the chart's other keys stay.
expect 1 "the object store's nodeAffinity" "key: node.example.com/storage" object-store.yaml
expect 1 "the object store's podAntiAffinity" "topologyKey: topology.kubernetes.io/zone" object-store.yaml
expect 1 "the object store's podAntiAffinity instead of the chart's required one" \
  "requiredDuringSchedulingIgnoredDuringExecution:" object-store.yaml
expect 1 "the backup store's nodeAffinity" "key: node.example.com/archive" backup.yaml
expect 1 "the backup store keeps the chart's podAntiAffinity" "podAntiAffinity:" backup.yaml
# Spread: the component's constraints replace the chart's, one without labelSelector gets the component's pods.
expect 1 "api's own spread" "topologyKey: topology.kubernetes.io/zone" server.yaml
expect 2 "realtime and worker keep the chart's spread" "topologyKey: kubernetes.io/hostname" server.yaml
expect 3 "every spread selects its role's pods" "labelSelector:" server.yaml
# PostgreSQL: CloudNativePG's affinity with the node selection, the spread selects the cluster's pods.
expect 1 "PostgreSQL's affinity" "podAntiAffinityType: required" postgres.yaml
expect 1 "PostgreSQL's nodeSelector" "node.example.com/pool: db" postgres.yaml
expect 1 "PostgreSQL's spread selects its pods" "cnpg.io/cluster: nacho-postgres" postgres.yaml
# Containers, variables and volumes of their own; the init container before the migration.
expect 1 "api's init container comes first" "- image: registry.example.com/db-proxy:2.0.0" server.yaml
if ! grep -q -F "db-proxy" <<<"$(render --show-only templates/server.yaml | grep -A 1 -F "initContainers:")"; then
  echo "chart-extensions: api's own init container does not come before the migration" >&2
  failed=1
fi
expect 1 "api's sidecar" "image: registry.example.com/agent:1.0.0" server.yaml
expect 1 "api's variable" "name: HTTPS_PROXY" server.yaml
expect 1 "api's variables from a ConfigMap" "name: api-extra-env" server.yaml
expect 2 "api's volume and its mount" "name: agent-socket" server.yaml
expect 1 "api's variable in the pod of helm test" "name: HTTPS_PROXY" tests/probe.yaml
expect 1 "api's variables from a ConfigMap in the pod of helm test" "name: api-extra-env" tests/probe.yaml
# The pod of helm test has no container api: a reference to api's resources reads the probe's own there.
expect 1 "api's reference to its own resources" "containerName: api" server.yaml
expect 1 "api's resource reference in the pod of helm test" "resource: limits.memory" tests/probe.yaml
expect 0 "no container api in the pod of helm test" "containerName: api" tests/probe.yaml
expect 1 "Keycloak's init container" "image: registry.example.com/wait-for:1.0.0" keycloak.yaml
expect 1 "Keycloak's sidecar" "image: registry.example.com/log-shipper:1.0.0" keycloak.yaml
expect 1 "Keycloak's variable" "name: KC_LOG_LEVEL" keycloak.yaml
expect 3 "Keycloak's volume, the main container's mount and the sidecar's" "name: audit-logs" keycloak.yaml
# Services.
expect 1 "api's Service annotation" "example.com/service: api" server.yaml
expect 1 "realtime's Service annotation" "example.com/service: realtime" server.yaml
expect 1 "Keycloak's Service annotation" "example.com/service: keycloak" keycloak.yaml
# Ingresses: annotations for every one, per host name, and before sign-in, which gets routes of its own without
# Traefik's limit; what api and worker fetch from Keycloak stays without them.
expect 5 "the annotation for every Ingress, except where the host name's wins" "example.com/ingress: every" routes.yaml
expect 1 "the annotation of the host name files" "example.com/ingress: files" routes.yaml
expect 1 "the request size of the host name files" "example.com/body-size: 101m" routes.yaml
expect 2 "the limit before sign-in, on /auth/ and /hooks/ and on Keycloak's pages" "example.com/limit-rps" routes.yaml
expect 1 "the route before sign-in on the application's host name" "name: nacho-app-sign-in" routes.yaml
expect 1 "the back channel without the limit" "name: nacho-auth-backchannel" routes.yaml
expect 0 "no Traefik middleware without signInRateLimit" "router.middlewares"
expect 0 "no route of Traefik for TURN with calls.turn.route none" "kind: IngressRouteTCP"
# Labels on every resource of the chart (NATS' own carry its chart), digests, further manifests through tpl.
chart_labels=$(grep -c -F "helm.sh/chart: nacho-" <<<"$all" || true)
expect "$chart_labels" "commonLabels on every resource of the chart" "example.com/team: chat"
expect 1 "commonLabels on the Secrets the job generates" '\"example.com/team\":\"chat\"' secrets.yaml
expect 8 "the server image with its digest (three roles, their migrations, the Secrets job, helm test)" \
  "@sha256:1111111111"
expect 1 "a manifest of extraObjects with the chart's names" "name: 'nacho-app-tls'"
expect 1 "a manifest of extraObjects as a string" "EXAMPLE: \"1\""

exit "$failed"
