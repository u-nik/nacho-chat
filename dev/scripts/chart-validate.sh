#!/usr/bin/env bash
# Renders the chart with every value set of the chart checks and validates the output against the Kubernetes API of
# the oldest and the newest supported version (docs/specification.md 7.6), with kubeconform in Docker. The schemas of
# the CRDs the chart uses come from the CRDs catalog; kubeconform fetches them, like those of Kubernetes, over the
# network, both from a fixed commit so that the check stays the same until the commits are moved on; a newer
# Kubernetes version in KUBERNETES_VERSIONS (Taskfile.yml) needs a commit of the Kubernetes schemas that contains it.
# Every schema is downloaded once and then stays in dev/.local/kubeconform, which CI keeps between its runs, so that the
# check does not depend on GitHub delivering all of them every time.
# Usage: chart-validate.sh <helm command> <kubeconform image> <Kubernetes versions...>
set -euo pipefail

github=https://raw.githubusercontent.com
kubernetes_schemas=yannh/kubernetes-json-schema/e62c03bd5a52fd34ff6ac28d083e2a300e0ae7c1
crd_schemas=datreeio/CRDs-catalog/b47880ea17febcd167ee477066b2dee882a5c37a

# The groups of the custom resources, for which kubeconform asks the catalog and nobody else: it keeps only what it
# finds, so a place that lacks a schema would be asked again every time. A group that is missing here fails with
# "could not find schema".
crd_groups='"barmancloud.cnpg.io" "cert-manager.io" "external-secrets.io" "gateway.networking.k8s.io"'
crd_groups+=' "monitoring.coreos.com" "postgresql.cnpg.io" "traefik.io"'
# The address has to end in "json": otherwise kubeconform appends a path of its own.
schemas="$github/{{if eq .Group $crd_groups}}$crd_schemas/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}"
schemas+="{{else}}$kubernetes_schemas/{{.NormalizedKubernetesVersion}}-standalone{{.StrictSuffix}}"
schemas+="/{{.ResourceKind}}{{.KindSuffix}}{{end}}.json"

helm=$1
image=$2
shift 2

# The APIs of what the value sets switch on, as a cluster with these operators would announce them (checkAPIs).
apis=(
  postgresql.cnpg.io/v1/Cluster
  barmancloud.cnpg.io/v1/ObjectStore
  traefik.io/v1alpha1/Middleware
  traefik.io/v1alpha1/IngressRouteTCP
  gateway.networking.k8s.io/v1/HTTPRoute
  monitoring.coreos.com/v1/PodMonitor
  monitoring.coreos.com/v1/PrometheusRule
  external-secrets.io/v1/ExternalSecret
  metrics.k8s.io/v1beta1
)
api_args=()
for api in "${apis[@]}"; do api_args+=(--api-versions "$api"); done

# Release name and values per set: the minimal defaults, the local cluster over the production profile and over the
# defaults, the profile with the example of a production environment, every data store external, an organization's
# identity provider with Gateway API under a release without "nacho", every extension point for existing clusters, and
# calls through the chart's media server and through an existing one (all five over the profile).
profile=.infra/values-production.yaml
sets=(
  "nacho --set smtp.host=smtp.mail.example"
  "nacho --values $profile --values dev/values.local.yaml"
  "nacho --values dev/values.local.yaml"
  "nacho --values $profile --values docs/values.example.yaml"
  "nacho --values $profile --values tests/chart/external.yaml"
  "chat --values $profile --values tests/chart/organization.yaml"
  "nacho --values $profile --values tests/chart/extensions.yaml"
  "nacho --values $profile --values tests/chart/calls.yaml"
  "nacho --values $profile --values tests/chart/calls-external.yaml"
)

cache=dev/.local/kubeconform
mkdir -p "$cache"
# The files are to belong to whoever runs this: in rootless Docker, that is root in the container.
user=$(id -u):$(id -g)
if [[ $(docker info --format '{{.SecurityOptions}}') == *name=rootless* ]]; then user=0:0; fi

# validate <Kubernetes version> <release> <helm arguments...>
validate() {
  local version=$1 release=$2
  shift 2
  # shellcheck disable=SC2086 # the helm command is a word list on purpose
  $helm template "$release" .infra --namespace "$release" --kube-version "$version" "${api_args[@]}" "$@" |
    docker run --rm -i --user "$user" --volume "$PWD/$cache:/cache" "$image" \
      -strict -summary -kubernetes-version "$version" -cache /cache -schema-location "$schemas" -
}

failed=0
for version in "$@"; do
  for set in "${sets[@]}"; do
    read -r -a args <<<"$set"
    echo "Kubernetes $version: ${args[*]}"
    # GitHub now and then refuses a schema for a moment, and kubeconform gives up after three attempts, within a second
    # if the answer is 429. What has arrived stays in the cache, so another run asks only for what is missing. Once a
    # value set has failed for good, the others no longer wait: an outage would take longer than the job in CI may.
    for pause in 5 20 0; do
      status=0
      output=$(validate "$version" "${args[@]}") || status=$?
      if [ "$status" = 0 ] || [ "$pause" = 0 ] || [ "$failed" = 1 ]; then break; fi
      grep -m 1 -E '(downloading schema at|parsing schema from) ' <<<"$output" >&2 || break
      echo "GitHub did not deliver every schema; once more in $pause seconds." >&2
      sleep "$pause"
    done
    printf '%s\n' "$output"
    [ "$status" = 0 ] || failed=1
  done
done
# kubeconform keeps what it received before it reads it, and never replaces it.
[ "$failed" = 0 ] || echo "If a schema cannot be read although it exists, delete $cache and run this again." >&2
exit "$failed"
