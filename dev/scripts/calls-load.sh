#!/usr/bin/env bash
# Media load test against the local cluster (docs/operations.md, Calls). LiveKit's load tester (lk load-test) puts
# simulated people into one call: publishers send generated video (and audio), and everyone receives the others. The
# script measures what the media server needs once all of them are in: CPU from its cgroup, traffic from its network
# interface, averaged over the time in between.
#
# The tester runs as a pod in the application's namespace, in place of browsers, and talks to the media server
# directly (its NetworkPolicy lets in the component calls-load-test). It signs with the key pair from the Secret of
# calls, which never leaves the cluster. The call's room belongs to no call of the application: api logs a warning
# for every join and leave. More people than calls.maxParticipants are refused.
#
# Usage: calls-load.sh <kubeconfig> <context> <namespace> [lk load-test options]
# Without options: 4 people with camera and 16 who only watch, for two minutes. --duration is always set, one minute
# at least; the measurement leaves out the start until everybody is in and the last ten seconds.
set -euo pipefail

kubeconfig=$1
context=$2
namespace=$3
shift 3
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context" --namespace "$namespace")
image=docker.io/livekit/livekit-cli:v2.20.2@sha256:e11ef86b0f323180316da9f431ecbe34254eebb0177634f55bde1f4846e6cdff
name=calls-load-test

options=("$@")
if [ ${#options[@]} -eq 0 ]; then
  options=(--video-publishers 4 --subscribers 16)
fi
# What the timing needs from the options: the duration, and how long until everybody is in.
duration=""
testers=0
per_second=5
room=""
for ((i = 0; i < ${#options[@]}; i++)); do
  value=${options[i + 1]:-}
  case "${options[i]}" in
    --duration) duration=$value ;;
    --video-publishers | --publishers | --audio-publishers | --subscribers) testers=$((testers + value)) ;;
    --num-per-second) per_second=$value ;;
    --room) room=$value ;;
  esac
done
if [ -z "$duration" ]; then
  duration=2m
  options+=(--duration "$duration")
fi
if [ -z "$room" ]; then
  options+=(--room "$name")
fi
case "$duration" in
  *h) seconds=$((${duration%h} * 3600)) ;;
  *m) seconds=$((${duration%m} * 60)) ;;
  *s) seconds=${duration%s} ;;
  *)
    echo "calls-load.sh: --duration $duration: a whole number with s, m or h" >&2
    exit 2
    ;;
esac
ramp=$((testers / per_second + 15))
window=$((seconds - ramp - 10))
if [ "$testers" -eq 0 ] || [ "$window" -lt 20 ]; then
  echo "calls-load.sh: needs testers and a --duration that leaves at least 20 s after $ramp s of joining" >&2
  exit 2
fi

livekit=$("${kubectl[@]}" get pods --selector app.kubernetes.io/instance=nacho,app.kubernetes.io/component=livekit \
  --field-selector status.phase=Running --output 'jsonpath={.items[0].metadata.name}')
if [ -z "$livekit" ]; then
  echo "calls-load.sh: no media server runs in $namespace (calls.enabled, dev/values.local.yaml)" >&2
  exit 1
fi
# The Secret the media server takes its key pair from (secrets.calls).
secret=$("${kubectl[@]}" get deployment nacho-livekit \
  --output 'jsonpath={.spec.template.spec.containers[0].env[?(@.name=="NACHO_CALLS_API_KEY")].valueFrom.secretKeyRef.name}')

# A pod that may start under Pod Security "restricted".
overrides=$(node -e '
const [image, name, secret, ...args] = process.argv.slice(1);
const key = (k) => ({ valueFrom: { secretKeyRef: { name: secret, key: k } } });
process.stdout.write(JSON.stringify({ spec: {
  securityContext: { runAsNonRoot: true, runAsUser: 65532, runAsGroup: 65532, seccompProfile: { type: "RuntimeDefault" } },
  containers: [{
    name, image, args: ["load-test", ...args],
    env: [
      { name: "HOME", value: "/tmp" },
      { name: "LIVEKIT_LEGACY_AUTH", value: "1" },
      { name: "LIVEKIT_URL", value: "ws://nacho-livekit:7880" },
      { name: "LIVEKIT_API_KEY", ...key("apiKey") },
      { name: "LIVEKIT_API_SECRET", ...key("apiSecret") },
    ],
    securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] } },
  }],
} }));
' "$image" "$name" "$secret" "${options[@]}")

"${kubectl[@]}" delete pod "$name" --ignore-not-found --wait >/dev/null
trap '"${kubectl[@]}" delete pod "$name" --ignore-not-found --wait=false >/dev/null' EXIT
"${kubectl[@]}" run "$name" --image="$image" --restart=Never --quiet --overrides="$overrides" \
  --labels="app.kubernetes.io/name=nacho,app.kubernetes.io/instance=nacho,app.kubernetes.io/component=$name" >/dev/null
"${kubectl[@]}" wait --for=jsonpath='{.status.phase}'=Running "pod/$name" --timeout=300s >/dev/null

# CPU time of the media server's container in microseconds, bytes received and sent by its pod, the laptop's clock.
sample() {
  # shellcheck disable=SC2016 # expanded in the pod
  echo "$("${kubectl[@]}" exec "$livekit" -c livekit -- sh -c \
    'echo $(sed -n "s/^usage_usec //p" /sys/fs/cgroup/cpu.stat) $(cat /sys/class/net/eth0/statistics/rx_bytes) $(cat /sys/class/net/eth0/statistics/tx_bytes)') $(date +%s)"
}
echo "$testers testers join for $ramp s, then the media server is measured for $window s ..."
sleep "$ramp"
before=$(sample)
sleep "$window"
after=$(sample)

"${kubectl[@]}" wait --for=jsonpath='{.status.phase}'=Succeeded "pod/$name" --timeout=$((seconds + 60))s >/dev/null ||
  echo "calls-load.sh: the tester did not end as expected" >&2
"${kubectl[@]}" logs "$name"
echo
awk -v testers="$testers" -v before="$before" -v after="$after" 'BEGIN {
  split(before, b, " "); split(after, a, " ")
  t = a[4] - b[4]
  printf "Media server with %d testers in one call, over %d s:\n", testers, t
  printf "  CPU       %.2f cores\n", (a[1] - b[1]) / 1e6 / t
  printf "  received  %.1f Mbit/s\n", (a[2] - b[2]) * 8 / 1e6 / t
  printf "  sent      %.1f Mbit/s\n", (a[3] - b[3]) * 8 / 1e6 / t
}'
