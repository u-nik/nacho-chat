#!/usr/bin/env bash
# Renders the chart with every value set of the chart checks and validates the output against the Kubernetes API of
# the oldest and the newest supported version (docs/specification.md 7.6), with kubeconform in Docker. The schemas of
# the CRDs the chart uses come from the CRDs catalog; kubeconform fetches them, like those of Kubernetes, over the
# network. Usage: chart-validate.sh <helm command> <kubeconform image> <Kubernetes versions...>
set -euo pipefail

helm=$1
image=$2
shift 2

# The APIs of what the value sets switch on, as a cluster with these operators would announce them (checkAPIs).
apis=(
  postgresql.cnpg.io/v1/Cluster
  barmancloud.cnpg.io/v1/ObjectStore
  traefik.io/v1alpha1/Middleware
  gateway.networking.k8s.io/v1/HTTPRoute
  monitoring.coreos.com/v1/PodMonitor
  monitoring.coreos.com/v1/PrometheusRule
  external-secrets.io/v1/ExternalSecret
  metrics.k8s.io/v1beta1
)
api_args=()
for api in "${apis[@]}"; do api_args+=(--api-versions "$api"); done

# Release name and values per set: the defaults with everything bundled, the local cluster, the example of a
# production environment, every data store external, and an existing Keycloak under a release without "nacho".
sets=(
  "nacho --set smtp.host=smtp.mail.example"
  "nacho --values dev/values.local.yaml"
  "nacho --values docs/values.production.yaml"
  "nacho --values tests/chart/external.yaml"
  "chat --values tests/chart/existing-keycloak.yaml"
)

failed=0
for version in "$@"; do
  for set in "${sets[@]}"; do
    read -r -a args <<<"$set"
    echo "Kubernetes $version: ${args[*]}"
    # shellcheck disable=SC2086 # the helm command is a word list on purpose
    if ! $helm template "${args[0]}" .infra --namespace "${args[0]}" --kube-version "$version" "${api_args[@]}" "${args[@]:1}" |
      docker run --rm -i "$image" -strict -summary -kubernetes-version "$version" \
        -schema-location default \
        -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json' \
        -; then
      failed=1
    fi
  done
done
exit "$failed"
