#!/usr/bin/env bash
# Brings up an existing Keycloak for tests/chart/existing-keycloak.yaml (docs/specification.md 5.3, 7.5) in a
# namespace of its own: the official image of the given version with the theme and captcha JARs that
# apps/keycloak/build-jars.sh builds for the release (dev/install/keycloak.yaml). Its admin account is that of the
# Secret keycloak-config-cli reads in the application's namespace (dev/manifests/secrets.yaml). The local mailbox in
# that namespace accepts its emails as well.
# Usage: existing-keycloak.sh <kubeconfig> <context> <namespace of Keycloak> <namespace of the application> <image>
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

kubeconfig=$1
context=$2
keycloak=$3
app=$4
image=$5
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context")

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

"${kubectl[@]}" create namespace "$keycloak" --dry-run=client -o yaml | "${kubectl[@]}" apply -f -
"${kubectl[@]}" label namespace "$keycloak" --overwrite \
  pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/warn=restricted
"${kubectl[@]}" --namespace "$app" apply -f dev/manifests/secrets.yaml

# The admin account, through files: values never go through a command line.
mkdir "$work/admin"
for key in username password; do
  "${kubectl[@]}" --namespace "$app" get secret nacho-keycloak-admin -o "jsonpath={.data.$key}" | base64 --decode \
    >"$work/admin/$key"
  [ -s "$work/admin/$key" ] || {
    echo "existing-keycloak.sh: the Secret nacho-keycloak-admin in $app has no $key" >&2
    exit 1
  }
done
"${kubectl[@]}" --namespace "$keycloak" create secret generic keycloak-admin --from-file "$work/admin" \
  --dry-run=client -o yaml | "${kubectl[@]}" apply -f -

# The JARs as a release publishes them; the version in their names does not matter here.
apps/keycloak/build-jars.sh "$work/providers" install-test >/dev/null
# Applied on the server: kubectl apply would copy the JARs into an annotation, whose limit they nearly reach.
"${kubectl[@]}" --namespace "$keycloak" create configmap keycloak-providers --from-file "$work/providers" \
  --dry-run=client -o yaml | "${kubectl[@]}" apply --server-side --force-conflicts -f -

sed "s|KEYCLOAK_IMAGE|$image|" dev/install/keycloak.yaml | "${kubectl[@]}" --namespace "$keycloak" apply -f -
# Whoever runs the mailbox lets this Keycloak send through it (docs/operations.md, step 4): the chart's default deny
# covers every pod of the application's namespace.
"${kubectl[@]}" --namespace "$app" apply -f - <<YAML
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: nacho-mailpit-existing-keycloak
  labels: { app.kubernetes.io/name: mailpit }
spec:
  podSelector:
    matchLabels: { app.kubernetes.io/name: mailpit }
  policyTypes: [Ingress]
  ingress:
    - from:
        - namespaceSelector:
            matchLabels: { kubernetes.io/metadata.name: $keycloak }
          podSelector:
            matchLabels: { app.kubernetes.io/name: keycloak }
      ports:
        - port: smtp
YAML
# The first start builds Keycloak with the providers.
"${kubectl[@]}" --namespace "$keycloak" rollout status deployment/keycloak --timeout 10m
echo "Keycloak $image ready in the namespace $keycloak."
