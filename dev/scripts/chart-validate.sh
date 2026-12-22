#!/usr/bin/env bash
# Renders the chart with every value set of the chart checks and validates the output against the Kubernetes API of
# the oldest and the newest supported version (docs/specification.md 7.6), with kubeconform in Docker. The schemas of
# the CRDs the chart uses come from the CRDs catalog; kubeconform fetches them, like those of Kubernetes, over the
# network, both from a fixed commit so that the check stays the same until the commits are moved on; a newer
# Kubernetes version in KUBERNETES_VERSIONS (Taskfile.yml) needs a commit of the Kubernetes schemas that contains it.
# Usage: chart-validate.sh <helm command> <kubeconform image> <Kubernetes versions...>
set -euo pipefail

kubernetes_schemas=https://raw.githubusercontent.com/yannh/kubernetes-json-schema/e62c03bd5a52fd34ff6ac28d083e2a300e0ae7c1
crd_schemas=https://raw.githubusercontent.com/datreeio/CRDs-catalog/b47880ea17febcd167ee477066b2dee882a5c37a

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

failed=0
for version in "$@"; do
  for set in "${sets[@]}"; do
    read -r -a args <<<"$set"
    echo "Kubernetes $version: ${args[*]}"
    # shellcheck disable=SC2086 # the helm command is a word list on purpose
    if ! $helm template "${args[0]}" .infra --namespace "${args[0]}" --kube-version "$version" "${api_args[@]}" "${args[@]:1}" |
      docker run --rm -i "$image" -strict -summary -kubernetes-version "$version" \
        -schema-location "$kubernetes_schemas/{{.NormalizedKubernetesVersion}}-standalone{{.StrictSuffix}}/{{.ResourceKind}}{{.KindSuffix}}.json" \
        -schema-location "$crd_schemas/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json" \
        -; then
      failed=1
    fi
  done
done
exit "$failed"
