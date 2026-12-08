#!/usr/bin/env bash
# Checks the NetworkPolicies in the local cluster (docs/specification.md 7.1): short-lived pods with the labels of a
# role try to reach the components, and every result must match the expectation. A pod without a
# role reaches nothing. Usage: network-policies.sh <kubeconfig> <context> <namespace>
set -euo pipefail

kubeconfig=$1
context=$2
namespace=$3
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context" --namespace "$namespace")

# Per line: name of the pod, its labels and what it should reach (open) or not (closed). The labels are those of
# the release nacho (task deploy).
checks=$(
  cat <<'EOF'
probe-stranger run=nacho-network-probe nacho-api:9090=closed nacho-clamd:3310=closed nacho-postgres-rw:5432=closed nacho-nats:4222=closed nacho-object-store:9000=closed nacho-keycloak:8080=closed nacho-mailpit:1025=closed nacho-backup-store:9000=closed
probe-worker app.kubernetes.io/name=nacho,app.kubernetes.io/instance=nacho,app.kubernetes.io/component=worker nacho-clamd:3310=open nacho-postgres-rw:5432=open nacho-nats:4222=open nacho-object-store:9000=open nacho-mailpit:1025=open nacho-keycloak:8080=open nacho-api:9090=closed nacho-backup-store:9000=closed
probe-api app.kubernetes.io/name=nacho,app.kubernetes.io/instance=nacho,app.kubernetes.io/component=api nacho-postgres-rw:5432=open nacho-nats:4222=open nacho-object-store:9000=open nacho-clamd:3310=closed nacho-mailpit:1025=closed nacho-keycloak:8080=closed nacho-backup-store:9000=closed
probe-realtime app.kubernetes.io/name=nacho,app.kubernetes.io/instance=nacho,app.kubernetes.io/component=realtime nacho-postgres-rw:5432=open nacho-nats:4222=open nacho-object-store:9000=closed nacho-clamd:3310=closed
probe-keycloak app.kubernetes.io/name=nacho,app.kubernetes.io/instance=nacho,app.kubernetes.io/component=keycloak nacho-api:9090=open nacho-postgres-rw:5432=open nacho-mailpit:1025=open nacho-nats:4222=closed
probe-config app.kubernetes.io/name=nacho,app.kubernetes.io/instance=nacho,app.kubernetes.io/component=keycloak-config nacho-keycloak:8080=open nacho-postgres-rw:5432=closed
probe-backup-files app.kubernetes.io/name=nacho,app.kubernetes.io/instance=nacho,app.kubernetes.io/component=backup-files nacho-object-store:9000=open nacho-backup-store:9000=open nacho-postgres-rw:5432=closed
probe-backup-offsite app.kubernetes.io/name=nacho,app.kubernetes.io/instance=nacho,app.kubernetes.io/component=backup-offsite nacho-backup-store:9000=open nacho-object-store:9000=closed nacho-postgres-rw:5432=closed
probe-restore-check app.kubernetes.io/name=nacho,app.kubernetes.io/instance=nacho,app.kubernetes.io/component=restore-check nacho-postgres-rw:5432=open nacho-backup-store:9000=closed nacho-object-store:9000=closed
EOF
)

# A pod that may start under Pod Security "restricted" and tries every target once. It carries the labels
# of the role so that the role's NetworkPolicies apply to it, and it never reports ready: this way the Services of
# these labels get no endpoint that listens to nothing, even if the E2E suite runs alongside.
probe() {
  probe_in "$namespace" "$@"
}

# probe in another namespace, for example that of the ingress controller.
probe_in() {
  local in=$1 name=$2 labels=$3 script=$4
  local overrides
  overrides=$(printf '{"spec":{"securityContext":{"runAsNonRoot":true,"runAsUser":65534,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"%s","image":"busybox:1.37","command":["sh","-c",%s],"readinessProbe":{"exec":{"command":["false"]},"periodSeconds":60},"securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}}]}}' \
    "$name" "$(printf '%s' "$script" | node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(0, "utf8")))')")
  "${kubectl[@]}" --namespace "$in" run "$name" --image=busybox:1.37 --restart=Never --rm -i --quiet --labels="$labels" --overrides="$overrides"
}

failed=0
while read -r name labels expectations; do
  script=""
  for entry in $expectations; do
    target=${entry%=*}
    script+="if nc -z -w 3 ${target%:*} ${target#*:}; then echo $target=open; else echo $target=closed; fi; "
  done
  got=$(probe "$name" "$labels" "$script")
  for entry in $expectations; do
    if ! grep -qx "$entry" <<<"$got"; then
      echo "$name: expected $entry, was $(grep "^${entry%=*}=" <<<"$got" || echo 'nothing')" >&2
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

# In the tests, clamd knows only the test signature and reaches nothing, neither inside the cluster nor outside.
for target in nacho-postgres-rw/5432 1.1.1.1/443; do
  if "${kubectl[@]}" exec deploy/nacho-clamd -c clamd -- timeout 3 bash -c "</dev/tcp/$target" 2>/dev/null; then
    echo "clamd reaches $target" >&2
    failed=1
  fi
done

if [ "$failed" -ne 0 ]; then
  exit 1
fi
echo "NetworkPolicies as expected."
