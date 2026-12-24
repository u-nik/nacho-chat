#!/usr/bin/env bash
# Rollout test in the local cluster (docs/specification.md 5.12): with build A running, it rolls out build B,
# whose files under assets/ differ, while dev/scripts/rollout-probe.mjs asks the Ingress, like browsers of both
# builds, for the document and the files of A and B. Not a single answer may fail, and after the rollout, when
# only pods of B are left, a tab of A must still load all its files. At the end, A runs again as before, also
# when the test fails.
#
# The rollout to B is also the second of the two steps in which an installation makes NATS ask for credentials
# (docs/operations.md, Upgrades): A runs with a NATS that lets everybody in, and the one that comes with B refuses
# whoever has none. It must have to refuse nobody.
#
# A is what runs (task deploy before this). B is the same source with one line more in the client's entry
# module: its hash changes, and with it the names of the chunks that import from it. api runs with two pods
# during the test, so that both builds answer side by side for a while.
# Usage: rollout.sh <helm command> <kubeconfig> <context> <namespace> <cluster> <origin> <ca>
set -euo pipefail

helm=$1
kubeconfig=$2
context=$3
namespace=$4
cluster=$5
origin=$6
ca=$7
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context" --namespace "$namespace")
release=nacho
api=nacho-api

image=$("${kubectl[@]}" get deployment "$api" -o jsonpath='{.spec.template.spec.containers[0].image}')
build_a=${image##*:}
build_b="$build_a-rollout"
replicas=$("${kubectl[@]}" get deployment "$api" -o jsonpath='{.spec.replicas}')
work=$(mktemp -d)
probe=""
built=""
changed=""
upgrading=""
# upgrade changes the release and waits until the cluster has followed. Helm runs beside the script, which waits
# for it: a signal ends the script at once, and cleanup must be able to end the upgrade in progress first. Helm
# refuses a second one for as long as one is running, and that one would leave B behind.
upgrade() {
  local status=0
  $helm upgrade "$release" .infra --namespace "$namespace" --reuse-values "$@" --wait --timeout 10m >/dev/null &
  upgrading=$!
  wait "$upgrading" || status=$?
  upgrading=""
  return "$status"
}
# However the test ends, A runs again as before, and Docker on this machine no longer holds the image of B (kind
# keeps its copy, as it keeps those of task deploy).
cleanup() {
  local status=$?
  if [ -n "$probe" ]; then kill "$probe" 2>/dev/null || true; fi
  if [ -n "$upgrading" ]; then
    # Helm marks the release as failed when it is told to end, and the next upgrade starts from there.
    kill "$upgrading" 2>/dev/null || true
    wait "$upgrading" 2>/dev/null || true
    upgrading=""
  fi
  if [ -n "$changed" ]; then
    echo "== Back to A"
    upgrade --set "image.server.tag=$build_a" --set "api.replicas=$replicas" --set nats.credentials.required=true ||
      { echo "rollout.sh: A is not running again; task deploy brings it back" >&2; status=1; }
  fi
  if [ -n "$built" ]; then docker image rm "nacho/server:$build_b" >/dev/null 2>&1 || true; fi
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

echo "== Build B from the sources of A ($build_a) with another entry module"
mkdir "$work/src"
# The files in the index and the new ones git does not ignore, as build-id.sh takes them for A. A file that was
# deleted without git knowing is still in that list, and no longer part of A either.
git ls-files -z -co --exclude-standard -- apps/server apps/web .dockerignore |
  xargs -0 sh -c 'for file; do if [ -e "$file" ] || [ -L "$file" ]; then printf "%s\0" "$file"; fi; done' sh |
  tar --null -T - -cf - | tar -xf - -C "$work/src"
printf '\n// Only in the rollout test: build B differs from A in the names of its files.\ndocument.documentElement.dataset.rollout = "%s";\n' \
  "$build_b" >>"$work/src/apps/web/src/main.tsx"
docker build --quiet -f "$work/src/apps/server/Dockerfile" --build-arg "BUILD=$build_b" -t "nacho/server:$build_b" "$work/src" >/dev/null
built=1
kind load docker-image --name "$cluster" "nacho/server:$build_b"

# The files of each build, from its image.
files_of() {
  local image=$1 dir=$2 container
  container=$(docker create "$image")
  docker cp --quiet "$container:/app/web" "$dir"
  docker rm "$container" >/dev/null
}
files_of "$image" "$work/a"
files_of "nacho/server:$build_b" "$work/b"
ls "$work/a/assets" >"$work/files-a"
ls "$work/b/assets" >"$work/files-b"
# The entry script a document names; nothing if it names none, which the check below reports.
entry_of() { grep -o 'src="/assets/index-[^"]*\.js"' "$1/index.html" | sed 's|src="/assets/||; s|"$||' || true; }
entry_a=$(entry_of "$work/a")
entry_b=$(entry_of "$work/b")
only_a=$(comm -23 "$work/files-a" "$work/files-b" | wc -l | tr -d ' ')
only_b=$(comm -13 "$work/files-a" "$work/files-b" | wc -l | tr -d ' ')
if [ "$only_a" -eq 0 ] || [ "$only_b" -eq 0 ] || [ -z "$entry_a" ] || [ -z "$entry_b" ] ||
  [ "$entry_a" = "$entry_b" ]; then
  echo "rollout.sh: build B has the same files as A; the test would check nothing" >&2
  exit 1
fi
echo "A has $(wc -l <"$work/files-a" | tr -d ' ') files, B $(wc -l <"$work/files-b" | tr -d ' '); $only_a only in A, $only_b only in B"

echo "== Two pods of api with A, and NATS lets everybody in"
changed=1
upgrade --set api.replicas=2 --set nats.credentials.required=false

echo "== Probe: a page of A is open"
node dev/scripts/rollout-probe.mjs "$origin" "$ca" "$entry_a" "$entry_b" "$work/a/assets" "$work/b/assets" \
  "$work/progress" &
probe=$!
rounds() { cat "$work/progress" 2>/dev/null || echo 0; }
# Waits until the probe has finished $1 more rounds.
await_rounds() {
  local want=$(($(rounds) + $1))
  for _ in $(seq 1 600); do
    if [ "$(rounds)" -ge "$want" ]; then return; fi
    if ! kill -0 "$probe" 2>/dev/null; then echo "rollout.sh: the probe stopped" >&2; exit 1; fi
    sleep 0.1
  done
  echo "rollout.sh: the probe finished no round within a minute" >&2
  exit 1
}
await_rounds 2

echo "== Rollout to B, and NATS asks for credentials"
upgrade --set "image.server.tag=$build_b" --set nats.credentials.required=true
"${kubectl[@]}" rollout status "deployment/$api" --timeout 5m >/dev/null
# Helm and kubectl call the rollout done while the last pod of A is still ending, and it answers until the Ingress
# has let go of it. The rounds that count begin once it is gone.
selector=$("${kubectl[@]}" get deployment "$api" \
  -o go-template='{{range $key, $value := .spec.selector.matchLabels}}{{$key}}={{$value}},{{end}}')
left=1
for _ in $(seq 1 120); do
  # On its own line: a list that fails ends the test, it does not count as no pod left.
  images=$("${kubectl[@]}" get pods --selector "${selector%,}" \
    -o jsonpath='{range .items[*]}{.spec.containers[0].image}{"\n"}{end}')
  left=$(printf '%s\n' "$images" | grep -cFx "$image" || true)
  if [ "$left" -eq 0 ]; then break; fi
  sleep 1
done
if [ "$left" -ne 0 ]; then
  echo "rollout.sh: a pod of A is still there two minutes after the rollout" >&2
  exit 1
fi
# Only pods of B answer now: every file of A comes from the object store, as for a tab of A that is still open.
await_rounds 3

kill -TERM "$probe"
status=0
wait "$probe" || status=$?
probe=""
if [ "$status" -ne 0 ]; then
  echo "rollout.sh: requests failed during or after the rollout" >&2
  exit 1
fi
echo "No request failed during the rollout, and a tab of A still loads its files."

# The pod of NATS is as old as its demand for credentials: its log names everybody it has refused since. cid is a client;
# of several nodes, those still without credentials are refused as well (rid) until they have restarted.
nats=statefulset/nacho-nats
variables=$("${kubectl[@]}" get "$nats" -o jsonpath='{.spec.template.spec.containers[*].env[*].name}')
if ! grep -q NACHO_FROM_SECRET_PASSWORD <<<"$variables"; then
  echo "rollout.sh: NATS does not ask for credentials after the rollout" >&2
  exit 1
fi
"${kubectl[@]}" logs "$nats" --container nats >"$work/nats.log"
if grep -E 'cid:[0-9]+ .*authentication error' "$work/nats.log" >&2; then
  echo "rollout.sh: NATS refused a pod during the rollout" >&2
  exit 1
fi
for role in api realtime worker; do
  # The last word of a role on the matter, as JSON: connected, for the first time or again.
  last=$("${kubectl[@]}" logs "deployment/nacho-$role" | { grep -o -E '"msg":"nats [a-z ]+"' || true; } | tail -n 1)
  case "$last" in
    '"msg":"nats connected"' | '"msg":"nats reconnected"') ;;
    *)
      echo "rollout.sh: $role is not connected to NATS after the rollout: ${last:-it does not mention NATS}" >&2
      exit 1
      ;;
  esac
done
echo "NATS asks for credentials now and had to refuse no pod."
