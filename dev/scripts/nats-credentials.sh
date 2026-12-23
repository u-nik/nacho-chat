#!/usr/bin/env bash
# Checks in the local cluster that NATS itself keeps strangers out (docs/specification.md 5.8), as in a cluster that
# enforces no NetworkPolicies: a pod without a role gets a policy of its own that opens every port of NATS to it. Without
# credentials or with wrong ones it can neither subscribe nor publish, nor join as a further node, and the monitoring
# port does not answer; with the credentials of the roles it gets the subjects of the events and nothing else. The policy
# and the pod go at the end.
# Usage: nats-credentials.sh <kubeconfig> <context> <namespace>
set -euo pipefail

kubeconfig=$1
context=$2
namespace=$3
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context" --namespace "$namespace")
probe=nacho-nats-probe
nodes=app.kubernetes.io/name=nats,app.kubernetes.io/instance=nacho,app.kubernetes.io/component=nats

cleanup() {
  "${kubectl[@]}" delete networkpolicy,pod "$probe" --ignore-not-found --wait=false >/dev/null
}
trap cleanup EXIT
"${kubectl[@]}" delete pod "$probe" --ignore-not-found --wait >/dev/null

"${kubectl[@]}" apply -f - >/dev/null <<EOF
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: $probe
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/name: nats
      app.kubernetes.io/instance: nacho
      app.kubernetes.io/component: nats
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector:
            matchLabels: { run: $probe }
---
# The credentials reach the pod as they reach the roles, from the Secret, and appear on no command line.
apiVersion: v1
kind: Pod
metadata:
  name: $probe
  labels: { run: $probe }
spec:
  restartPolicy: Never
  # sleep ignores the signal to end.
  terminationGracePeriodSeconds: 0
  automountServiceAccountToken: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 65534
    seccompProfile: { type: RuntimeDefault }
  containers:
    - name: probe
      image: busybox:1.37
      command: [sleep, "600"]
      env:
        - name: NATS_USER
          valueFrom: { secretKeyRef: { name: nacho-nats, key: username } }
        - name: NATS_PASSWORD
          valueFrom: { secretKeyRef: { name: nacho-nats, key: password } }
      securityContext:
        allowPrivilegeEscalation: false
        capabilities: { drop: [ALL] }
EOF
"${kubectl[@]}" wait --for=condition=Ready "pod/$probe" --timeout=120s >/dev/null

# say <host> <port> <who> <command>...: what NATS answers to a client that connects as nobody, as a stranger with a wrong
# password or as the roles, and sends the commands and a PING. A PONG says that NATS has taken all of it.
# shellcheck disable=SC2016 # the variables are for the shell in the pod
say() {
  "${kubectl[@]}" exec -i "$probe" -- sh -c '
    host=$1 port=$2 who=$3
    shift 3
    case "$who" in
      nobody) login= ;;
      stranger) login="\"user\":\"$NATS_USER\",\"pass\":\"wrong\"," ;;
      roles) login="\"user\":\"$NATS_USER\",\"pass\":\"$NATS_PASSWORD\"," ;;
    esac
    {
      printf "CONNECT {%s\"verbose\":false,\"pedantic\":false}\r\n" "$login"
      for command; do printf "%b\r\n" "$command"; done
      printf "PING\r\n"
      sleep 1
    } | nc -w 3 "$host" "$port" 2>/dev/null | tr -d "\r" || true
  ' sh "$@" </dev/null
}

failed=0
# expect <description> <answer> <text that must be in it> [text that must not]
expect() {
  if ! grep -q -F -e "$3" <<<"$2"; then
    echo "nats-credentials.sh: $1: the answer lacks '$3': ${2:-nothing}" >&2
    failed=1
  fi
  if [ -n "${4:-}" ] && grep -q -F -e "$4" <<<"$2"; then
    echo "nats-credentials.sh: $1: NATS answers '$4'" >&2
    failed=1
  fi
}

# The policy applies within seconds. INFO comes before any sign-in: with it, the network lets the pod through, and
# what stops it from here on is NATS.
for ((tries = 0; ; tries++)); do
  answer=$(say nacho-nats 4222 nobody)
  if grep -q '^INFO ' <<<"$answer"; then break; fi
  if [ "$tries" -ge 20 ]; then
    echo "nats-credentials.sh: the probe does not reach NATS; the checks would prove nothing" >&2
    exit 1
  fi
  sleep 1
done

refused="Authorization Violation"
for who in nobody stranger; do
  expect "$who subscribes" "$(say nacho-nats 4222 "$who" 'SUB evt.> 1')" "$refused" PONG
  expect "$who publishes" "$(say nacho-nats 4222 "$who" 'PUB evt.probe 2\r\nhi')" "$refused" PONG
done

answer=$(say nacho-nats 4222 roles 'SUB evt.probe 1' 'PUB evt.probe 2\r\nhi')
expect "the roles publish and hear an event" "$answer" "MSG evt.probe 1 2" "Violation"
# shellcheck disable=SC2016 # a subject of NATS, not a variable
for command in 'SUB > 1' 'SUB $JS.API.> 1' 'SUB $KV.presence.> 1'; do
  expect "the roles send $command" "$(say nacho-nats 4222 roles "$command")" "Permissions Violation for Subscription"
done
# shellcheck disable=SC2016 # as above
for subject in probe '$JS.API.STREAM.DELETE.KV_presence' '$JS.API.STREAM.CREATE.other'; do
  expect "the roles publish to $subject" "$(say nacho-nats 4222 roles "PUB $subject 0\r\n")" "Permissions Violation for Publish"
done

addresses=$("${kubectl[@]}" get pods --selector "$nodes" -o jsonpath='{range .items[*]}{.status.podIP}{"\n"}{end}')
[ -n "$addresses" ] || { echo "nats-credentials.sh: no pod of NATS" >&2; exit 1; }
count=$(wc -l <<<"$addresses" | tr -d ' ')
while read -r address; do
  # Several nodes refuse whoever has no password of theirs, and the user of the roles is none of them. One node alone,
  # as in the local cluster, does not listen on their port at all.
  for who in nobody roles; do
    answer=$(say "$address" 6222 "$who")
    if [ "$count" -gt 1 ]; then
      expect "$who joins as a node" "$answer" "$refused" PONG
    elif [ -n "$answer" ]; then
      echo "nats-credentials.sh: a single node answers $who on the port of the nodes" >&2
      failed=1
    fi
  done
  if "${kubectl[@]}" exec "$probe" -- nc -z -w 3 "$address" 8222 </dev/null 2>/dev/null; then
    echo "nats-credentials.sh: the monitoring port answers another pod" >&2
    failed=1
  fi
done <<<"$addresses"

if [ "$failed" -ne 0 ]; then
  exit 1
fi
echo "NATS refuses whoever has no credentials, and the roles have no more than their subjects."
