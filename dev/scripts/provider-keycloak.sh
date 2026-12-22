#!/usr/bin/env bash
# Brings up the identity provider of the built-in sign-in in the local cluster (docs/specification.md 5.3, phase 4): the
# Keycloak of dev/install/keycloak.yaml, without JARs, with the realm `e2e` of dev/install/provider-realm.json, in a
# namespace of its own. dev/values.providers.yaml names it twice, trusted and not, and the browser tests
# (tests/e2e/broker.spec.ts) create its people through its admin API, whose account is that of the Secret
# nacho-keycloak-admin in the application's namespace (dev/manifests/secrets.yaml).
# Usage: provider-keycloak.sh <kubeconfig> <context> <namespace of Keycloak> <namespace of the application>
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

kubeconfig=$1
context=$2
keycloak=$3
app=$4
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context")
image=$(dev/scripts/keycloak-version.sh image bundled)

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

"${kubectl[@]}" create namespace "$keycloak" --dry-run=client -o yaml | "${kubectl[@]}" apply -f -
"${kubectl[@]}" label namespace "$keycloak" --overwrite \
  pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/warn=restricted

# The admin account, through files: values never go through a command line.
mkdir "$work/admin"
for key in username password; do
  "${kubectl[@]}" --namespace "$app" get secret nacho-keycloak-admin -o "jsonpath={.data.$key}" | base64 --decode \
    >"$work/admin/$key"
  [ -s "$work/admin/$key" ] || {
    echo "provider-keycloak.sh: the Secret nacho-keycloak-admin in $app has no $key" >&2
    exit 1
  }
done
"${kubectl[@]}" --namespace "$keycloak" create secret generic keycloak-admin --from-file "$work/admin" \
  --dry-run=client -o yaml | "${kubectl[@]}" apply -f -
realms=$("${kubectl[@]}" --namespace "$keycloak" create configmap keycloak-realms \
  --from-file e2e.json=dev/install/provider-realm.json --dry-run=client -o yaml | "${kubectl[@]}" apply -f -)

sed "s|KEYCLOAK_IMAGE|$image|" dev/install/keycloak.yaml | "${kubectl[@]}" --namespace "$keycloak" apply -f -
# The realm is imported at the start: a changed one needs a new pod.
if [[ $realms == *configured* ]]; then
  "${kubectl[@]}" --namespace "$keycloak" rollout restart deployment/keycloak
fi
"${kubectl[@]}" --namespace "$keycloak" rollout status deployment/keycloak --timeout 10m
