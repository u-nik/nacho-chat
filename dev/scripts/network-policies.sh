#!/usr/bin/env bash
# Checks the NetworkPolicies in the local cluster (docs/specification.md 7.1): short-lived pods with the labels of a
# role try to reach the components, and every result must match the expectation. A pod without a role reaches nothing
# but the media ports of calls, which browsers reach from anywhere. The installation says what runs where: bundled
# (task up), external (every data store in the namespace `stores`, task test:install:external) or existing-keycloak
# (Keycloak in the namespace `sso`, task test:install:keycloak). The first two sign people in without Keycloak
# (dev/values.local.yaml, docs/specification.md 5.3): nothing of the chart lets a pod that calls itself Keycloak in,
# not even to the internal port of api. The local mailbox still takes its mail (dev/manifests/mailpit.yaml), for the
# bundled Keycloak of task test:install:minimal. In the local cluster, the identity provider of the browser tests in the
# namespace `sso` reports ended sessions to api's internal port (signIn.backchannelFrom, dev/values.providers.yaml), and
# nothing else of its namespace.
# Usage: network-policies.sh <kubeconfig> <context> <namespace> [bundled|external|existing-keycloak]
set -euo pipefail

kubeconfig=$1
context=$2
namespace=$3
installation=${4:-bundled}
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context" --namespace "$namespace")

# The labels of a role of the release nacho (task deploy).
role() {
  echo "app.kubernetes.io/name=nacho,app.kubernetes.io/instance=nacho,app.kubernetes.io/component=$1"
}
stranger=run=nacho-network-probe

# Per line: the namespace of the pod (. for the application's), its name, its labels and what it should reach (open)
# or not (closed). From another namespace, the application's Services carry its name.
case "$installation" in
  bundled)
    checks=$(
      cat <<EOF
. probe-stranger $stranger nacho-api:9090=closed nacho-clamd:3310=closed nacho-postgres-rw:5432=closed nacho-nats:4222=closed nacho-object-store:9000=closed nacho-keycloak:8080=closed nacho-mailpit:1025=closed nacho-backup-store:9000=closed nacho-livekit:7880=closed nacho-livekit:5349=closed nacho-livekit-media:7881=open
. probe-worker $(role worker) nacho-clamd:3310=open nacho-postgres-rw:5432=open nacho-nats:4222=open nacho-object-store:9000=open nacho-mailpit:1025=open nacho-livekit:7880=open nacho-api:9090=closed nacho-backup-store:9000=closed
. probe-api $(role api) nacho-postgres-rw:5432=open nacho-nats:4222=open nacho-object-store:9000=open nacho-livekit:7880=open nacho-clamd:3310=closed nacho-mailpit:1025=closed nacho-backup-store:9000=closed
. probe-realtime $(role realtime) nacho-postgres-rw:5432=open nacho-nats:4222=open nacho-object-store:9000=closed nacho-clamd:3310=closed nacho-livekit:7880=closed
. probe-livekit $(role livekit) nacho-api:9090=open nacho-api:8080=closed nacho-postgres-rw:5432=closed nacho-nats:4222=closed
. probe-calls-load $(role calls-load-test) nacho-livekit:7880=open nacho-livekit:5349=closed nacho-api:9090=closed
traefik probe-ingress-calls $stranger nacho-livekit.$namespace:7880=open nacho-livekit.$namespace:5349=open nacho-livekit.$namespace:6789=closed
. probe-keycloak $(role keycloak) nacho-api:9090=closed nacho-postgres-rw:5432=closed nacho-nats:4222=closed
. probe-backup-files $(role backup-files) nacho-object-store:9000=open nacho-backup-store:9000=open nacho-postgres-rw:5432=closed
. probe-backup-offsite $(role backup-offsite) nacho-backup-store:9000=open nacho-object-store:9000=closed nacho-postgres-rw:5432=closed
. probe-restore-check $(role restore-check) nacho-postgres-rw:5432=open nacho-backup-store:9000=closed nacho-object-store:9000=closed
. probe-test $(role test) nacho-api:9090=open nacho-api:8080=closed nacho-postgres-rw:5432=closed
default probe-elsewhere $stranger nacho-api.$namespace:9090=closed nacho-postgres-rw.$namespace:5432=closed
EOF
    )
    # The identity provider of the browser tests runs only in the local cluster (dev/scripts/provider-keycloak.sh).
    if "${kubectl[@]}" get namespace sso >/dev/null 2>&1; then
      checks+=$'\n'"sso probe-provider $stranger nacho-api.$namespace:9090=open nacho-api.$namespace:8080=closed nacho-postgres-rw.$namespace:5432=closed nacho-nats.$namespace:4222=closed nacho-object-store.$namespace:9000=closed"
    fi
    ;;
  # The stores have no NetworkPolicies of the chart: the roles reach them, and they reach nothing of the
  # application.
  external)
    checks=$(
      cat <<EOF
. probe-stranger $stranger nacho-api:9090=closed nacho-mailpit:1025=closed nacho-livekit:7880=closed
. probe-worker $(role worker) postgres.stores:5432=open nats.stores:4222=open object-store.stores:9000=open clamd.stores:3310=open nacho-mailpit:1025=open nacho-api:9090=closed
. probe-api $(role api) postgres.stores:5432=open nats.stores:4222=open object-store.stores:9000=open nacho-livekit:7880=open nacho-mailpit:1025=closed
. probe-livekit $(role livekit) nacho-api:9090=open nacho-api:8080=closed
. probe-realtime $(role realtime) postgres.stores:5432=open nats.stores:4222=open
. probe-keycloak $(role keycloak) nacho-api:9090=closed
. probe-backup-files $(role backup-files) object-store.stores:9000=open backup-store.stores:9000=open
. probe-backup-offsite $(role backup-offsite) backup-store.stores:9000=open nacho-api:9090=closed
. probe-test $(role test) nacho-api:9090=open nacho-api:8080=closed
stores probe-store $stranger nacho-api.$namespace:9090=closed nacho-mailpit.$namespace:1025=closed
EOF
    )
    ;;
  # keycloak.external.namespaceSelector lets every pod of the namespace sso reach api's internal port, nobody else
  # outside the application's namespace; worker and keycloak-config-cli reach Keycloak.
  existing-keycloak)
    checks=$(
      cat <<EOF
. probe-stranger $stranger nacho-api:9090=closed nacho-clamd:3310=closed nacho-postgres-rw:5432=closed nacho-nats:4222=closed nacho-object-store:9000=closed nacho-mailpit:1025=closed nacho-backup-store:9000=closed
. probe-worker $(role worker) nacho-clamd:3310=open nacho-postgres-rw:5432=open nacho-nats:4222=open nacho-object-store:9000=open nacho-mailpit:1025=open keycloak.sso:8080=open nacho-api:9090=closed nacho-backup-store:9000=closed
. probe-api $(role api) nacho-postgres-rw:5432=open nacho-nats:4222=open nacho-object-store:9000=open nacho-livekit:7880=open nacho-clamd:3310=closed nacho-mailpit:1025=closed nacho-backup-store:9000=closed
. probe-livekit $(role livekit) nacho-api:9090=open nacho-api:8080=closed
. probe-realtime $(role realtime) nacho-postgres-rw:5432=open nacho-nats:4222=open nacho-object-store:9000=closed nacho-clamd:3310=closed
. probe-config $(role keycloak-config) keycloak.sso:8080=open nacho-postgres-rw:5432=closed
. probe-backup-files $(role backup-files) nacho-object-store:9000=open nacho-backup-store:9000=open nacho-postgres-rw:5432=closed
. probe-backup-offsite $(role backup-offsite) nacho-backup-store:9000=open nacho-object-store:9000=closed nacho-postgres-rw:5432=closed
. probe-restore-check $(role restore-check) nacho-postgres-rw:5432=open nacho-backup-store:9000=closed nacho-object-store:9000=closed
. probe-test $(role test) nacho-api:9090=open nacho-api:8080=closed nacho-postgres-rw:5432=closed
sso probe-sso $stranger nacho-api.$namespace:9090=open nacho-api.$namespace:8080=closed nacho-postgres-rw.$namespace:5432=closed nacho-nats.$namespace:4222=closed nacho-object-store.$namespace:9000=closed
default probe-elsewhere $stranger nacho-api.$namespace:9090=closed nacho-postgres-rw.$namespace:5432=closed nacho-livekit.$namespace:7880=closed
EOF
    )
    ;;
  *)
    echo "network-policies.sh: unknown installation $installation (bundled, external or existing-keycloak)" >&2
    exit 2
    ;;
esac

# A pod in the given namespace that may start under Pod Security "restricted" and tries every target once. It carries
# the labels of the role so that the role's NetworkPolicies apply to it, and it never reports ready: this way the
# Services of these labels get no endpoint that listens to nothing, even if the E2E suite runs alongside.
probe_in() {
  local in=$1 name=$2 labels=$3 script=$4
  local overrides
  overrides=$(printf '{"spec":{"securityContext":{"runAsNonRoot":true,"runAsUser":65534,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"%s","image":"busybox:1.37","command":["sh","-c",%s],"readinessProbe":{"exec":{"command":["false"]},"periodSeconds":60},"securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}}]}}' \
    "$name" "$(printf '%s' "$script" | node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(0, "utf8")))')")
  "${kubectl[@]}" --namespace "$in" run "$name" --image=busybox:1.37 --restart=Never --rm -i --quiet --labels="$labels" --overrides="$overrides"
}

failed=0
while read -r in name labels expectations; do
  [ "$in" != . ] || in=$namespace
  script=""
  for entry in $expectations; do
    target=${entry%=*}
    script+="if nc -z -w 3 ${target%:*} ${target#*:}; then echo $target=open; else echo $target=closed; fi; "
  done
  got=$(probe_in "$in" "$name" "$labels" "$script")
  for entry in $expectations; do
    if ! grep -qx "$entry" <<<"$got"; then
      echo "$name in $in: expected $entry, was $(grep "^${entry%=*}=" <<<"$got" || echo 'nothing')" >&2
      failed=1
    fi
  done
done <<<"$checks"

# Only the ingress controller reaches the solver that cert-manager creates in the namespace for HTTP-01. A pod
# with its label listens on its port for this; no Service selects it.
solver=probe-acme-solver
"${kubectl[@]}" delete pod "$solver" --ignore-not-found --wait >/dev/null
trap '"${kubectl[@]}" delete pod "$solver" --ignore-not-found --wait=false >/dev/null' EXIT
"${kubectl[@]}" run "$solver" --image=busybox:1.37 --restart=Never --quiet \
  --labels=acme.cert-manager.io/http01-solver=true \
  --overrides='{"spec":{"securityContext":{"runAsNonRoot":true,"runAsUser":65534,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"probe-acme-solver","image":"busybox:1.37","command":["nc","-lk","-p","8089","-e","true"],"securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}}]}}' >/dev/null
"${kubectl[@]}" wait --for=condition=Ready "pod/$solver" --timeout=120s >/dev/null
address=$("${kubectl[@]}" get pod "$solver" -o jsonpath='{.status.podIP}')
check="if nc -z -w 3 $address 8089; then echo open; else echo closed; fi"
for expectation in "traefik probe-ingress open" "$namespace probe-stranger closed"; do
  read -r in name want <<<"$expectation"
  got=$(probe_in "$in" "$name" run=nacho-network-probe "$check")
  if [ "$got" != "$want" ]; then
    echo "$name in $in: expected the solver $want, was ${got:-nothing}" >&2
    failed=1
  fi
done

# In the tests, clamd knows only the test signature and reaches nothing, neither inside the cluster nor outside. Only
# where the chart runs it.
if [ "$installation" != external ]; then
  for target in nacho-postgres-rw/5432 1.1.1.1/443; do
    if "${kubectl[@]}" exec deploy/nacho-clamd -c clamd -- timeout 3 bash -c "</dev/tcp/$target" 2>/dev/null; then
      echo "clamd reaches $target" >&2
      failed=1
    fi
  done
fi

if [ "$failed" -ne 0 ]; then
  exit 1
fi
echo "NetworkPolicies as expected."
