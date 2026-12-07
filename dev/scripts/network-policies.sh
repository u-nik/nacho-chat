#!/usr/bin/env bash
# Prüft die NetworkPolicies im lokalen Cluster (docs/specification.md 7.1): Kurzlebige Pods mit den Labels einer
# Rolle versuchen, die Bausteine zu erreichen, und jedes Ergebnis muss der Erwartung entsprechen. Ein Pod ohne
# Rolle erreicht nichts. Aufruf: network-policies.sh <kubeconfig> <context> <namespace>
set -euo pipefail

kubeconfig=$1
context=$2
namespace=$3
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context" --namespace "$namespace")

# Je Zeile: Name des Pods, seine Labels und, was er erreichen soll (offen) oder nicht (zu).
checks=$(
  cat <<'EOF'
probe-stranger run=nacho-network-probe nacho-api:9090=zu nacho-clamd:3310=zu nacho-postgres-rw:5432=zu nacho-nats:4222=zu nacho-object-store:9000=zu nacho-keycloak:8080=zu nacho-mailpit:1025=zu nacho-backup-store:9000=zu
probe-worker app.kubernetes.io/name=nacho,app.kubernetes.io/component=worker nacho-clamd:3310=offen nacho-postgres-rw:5432=offen nacho-nats:4222=offen nacho-object-store:9000=offen nacho-mailpit:1025=offen nacho-keycloak:8080=offen nacho-api:9090=zu nacho-backup-store:9000=zu
probe-api app.kubernetes.io/name=nacho,app.kubernetes.io/component=api nacho-postgres-rw:5432=offen nacho-nats:4222=offen nacho-object-store:9000=offen nacho-clamd:3310=zu nacho-mailpit:1025=zu nacho-keycloak:8080=zu nacho-backup-store:9000=zu
probe-realtime app.kubernetes.io/name=nacho,app.kubernetes.io/component=realtime nacho-postgres-rw:5432=offen nacho-nats:4222=offen nacho-object-store:9000=zu nacho-clamd:3310=zu
probe-keycloak app.kubernetes.io/name=nacho,app.kubernetes.io/component=keycloak nacho-api:9090=offen nacho-postgres-rw:5432=offen nacho-mailpit:1025=offen nacho-nats:4222=zu
probe-config app.kubernetes.io/name=nacho,app.kubernetes.io/component=keycloak-config nacho-keycloak:8080=offen nacho-postgres-rw:5432=zu
probe-backup-files app.kubernetes.io/name=nacho,app.kubernetes.io/component=backup-files nacho-object-store:9000=offen nacho-backup-store:9000=offen nacho-postgres-rw:5432=zu
probe-backup-offsite app.kubernetes.io/name=nacho,app.kubernetes.io/component=backup-offsite nacho-backup-store:9000=offen nacho-object-store:9000=zu nacho-postgres-rw:5432=zu
probe-restore-check app.kubernetes.io/name=nacho,app.kubernetes.io/component=restore-check nacho-postgres-rw:5432=offen nacho-backup-store:9000=zu nacho-object-store:9000=zu
EOF
)

# Ein Pod, der unter Pod Security „restricted“ starten darf und jedes Ziel einmal versucht. Er trägt die Labels
# der Rolle, damit ihn deren NetworkPolicies treffen, und meldet sich nie bereit: So bekommen die Services dieser
# Labels keinen Endpunkt, der auf nichts hört, auch wenn nebenher die E2E-Suite läuft.
probe() {
  probe_in "$namespace" "$@"
}

# probe in einem anderen Namespace, etwa dem des Ingress-Controllers.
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
    script+="if nc -z -w 3 ${target%:*} ${target#*:}; then echo $target=offen; else echo $target=zu; fi; "
  done
  got=$(probe "$name" "$labels" "$script")
  for entry in $expectations; do
    if ! grep -qx "$entry" <<<"$got"; then
      echo "$name: erwartet $entry, war $(grep "^${entry%=*}=" <<<"$got" || echo 'nichts')" >&2
      failed=1
    fi
  done
done <<<"$checks"

# Den Solver, den cert-manager für HTTP-01 im Namespace anlegt, erreicht nur der Ingress-Controller. Ein Pod mit
# seinem Label hört dafür auf seinem Port; kein Service wählt ihn.
solver=probe-acme-solver
"${kubectl[@]}" delete pod "$solver" --ignore-not-found --wait >/dev/null
trap '"${kubectl[@]}" delete pod "$solver" --ignore-not-found --wait=false >/dev/null' EXIT
"${kubectl[@]}" run "$solver" --image=busybox:1.37 --restart=Never --quiet \
  --labels=acme.cert-manager.io/http01-solver=true \
  --overrides='{"spec":{"securityContext":{"runAsNonRoot":true,"runAsUser":65534,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"probe-acme-solver","image":"busybox:1.37","command":["nc","-lk","-p","8089","-e","true"],"securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}}]}}' >/dev/null
"${kubectl[@]}" wait --for=condition=Ready "pod/$solver" --timeout=120s >/dev/null
address=$("${kubectl[@]}" get pod "$solver" -o jsonpath='{.status.podIP}')
check="if nc -z -w 3 $address 8089; then echo offen; else echo zu; fi"
for expectation in "traefik probe-ingress offen" "$namespace probe-stranger zu"; do
  read -r in name want <<<"$expectation"
  got=$(probe_in "$in" "$name" run=nacho-network-probe "$check")
  if [ "$got" != "$want" ]; then
    echo "$name in $in: erwartet den Solver $want, war ${got:-nichts}" >&2
    failed=1
  fi
done

# clamd kennt in den Tests nur die Testsignatur und erreicht nichts, weder im Cluster noch draußen.
for target in nacho-postgres-rw/5432 1.1.1.1/443; do
  if "${kubectl[@]}" exec deploy/nacho-clamd -c clamd -- timeout 3 bash -c "</dev/tcp/$target" 2>/dev/null; then
    echo "clamd erreicht $target" >&2
    failed=1
  fi
done

if [ "$failed" -ne 0 ]; then
  exit 1
fi
echo "NetworkPolicies wie erwartet."
