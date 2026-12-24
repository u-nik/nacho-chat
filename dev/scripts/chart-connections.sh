#!/usr/bin/env bash
# Checks that the chart sets the database connections of the roles, and that it refuses values where the bundled
# PostgreSQL has fewer connections than all pods together can open (docs/specification.md 7.1): the most pods of a role,
# one more during a rollout, times its pool and what a pod holds next to it, plus the reserve. The numbers below are
# worked out by hand, so that a change to the formula has to change them as well.
# Usage: chart-connections.sh <helm command>
set -euo pipefail

helm=$1
failed=0

render() {
  # shellcheck disable=SC2086 # the helm command is a word list on purpose
  $helm template nacho .infra --namespace nacho --set checkAPIs=false --set smtp.host=smtp.nacho.example "$@" 2>&1
}

# needs <count> <description> [helm arguments]: with exactly so many connections the values pass, with one fewer they
# are refused, and the message names the count.
needs() {
  local want=$1 what=$2 output
  shift 2
  if ! output=$(render "$@" --set postgres.maxConnections="$want"); then
    echo "chart-connections: $what: refused with $want connections: $(tail -n 1 <<<"$output")" >&2
    failed=1
  fi
  if output=$(render "$@" --set postgres.maxConnections=$((want - 1))); then
    echo "chart-connections: $what: accepted with $((want - 1)) connections, want at least $want" >&2
    failed=1
  elif ! grep -q -F "can need $want connections" <<<"$output"; then
    echo "chart-connections: $what: the refusal does not name $want connections: $(tail -n 1 <<<"$output")" >&2
    failed=1
  fi
}

# passes <description> [helm arguments]: the values pass as they are.
passes() {
  local what=$1 output
  shift
  if ! output=$(render "$@"); then
    echo "chart-connections: $what: $(tail -n 1 <<<"$output")" >&2
    failed=1
  fi
}

production=(--values .infra/values-production.yaml)
autoscaling=(--set autoscaling.api.enabled=true --set autoscaling.realtime.enabled=true --set autoscaling.worker.enabled=true)

# One pod each: 2 x (10 + 1) + 2 x (5 + 1) + 2 x (37 + 2) + 20.
needs 132 "minimal profile"
# Two pods each: 3 x (15 + 1) + 3 x (8 + 1) + 3 x (37 + 2) + 20.
needs 212 "production profile" "${production[@]}"
# Up to six pods each, whatever replicas says: 7 x (15 + 1) + 7 x (8 + 1) + 7 x (37 + 2) + 20.
needs 468 "production profile with autoscaling" "${production[@]}" "${autoscaling[@]}"
# One role alone grows to ten pods: 11 x (15 + 1) + 3 x (8 + 1) + 3 x (37 + 2) + 20.
needs 340 "autoscaling of api alone" "${production[@]}" --set autoscaling.api.enabled=true --set autoscaling.api.maxReplicas=10
# Another pool and another reserve: 2 x (40 + 1) + 2 x (5 + 1) + 2 x (37 + 2) + 30.
needs 202 "a pool and a reserve of its own" --set api.database.poolSize=40 --set postgres.reservedConnections=30

# The defaults are enough for what they come with, and in production also for autoscaling.
passes "the defaults of the minimal profile"
passes "the defaults of the production profile" "${production[@]}"
passes "the defaults of the production profile with autoscaling" "${production[@]}" "${autoscaling[@]}"
passes "the example of a production environment" "${production[@]}" --values docs/values.example.yaml
# How many connections a PostgreSQL outside the chart has is not known here.
passes "an external PostgreSQL" "${production[@]}" --values tests/chart/external.yaml --set postgres.maxConnections=25

# What arrives: the connections in the cluster and in the copy the restore check makes of it, the settings of each role.
expect() {
  local want=$1 what=$2 pattern=$3 got
  got=$(grep -c -F -e "$pattern" <<<"$all" || true)
  if [ "$got" != "$want" ]; then
    echo "chart-connections: $what: $got lines with '$pattern', want $want" >&2
    failed=1
  fi
}
all=$(render "${production[@]}" --set postgres.maxConnections=321 --set postgres.migrationLockTimeoutSeconds=11 \
  --set api.database.poolSize=16 --set realtime.database.poolSize=17 --set worker.database.poolSize=18 \
  --set api.database.connectTimeoutSeconds=21 --set api.database.statementTimeoutSeconds=22 \
  --set api.database.lockTimeoutSeconds=23 --set api.database.idleInTransactionTimeoutSeconds=24)
expect 2 "max_connections of the cluster and of the restore copy" 'max_connections: "321"'
expect 3 "a lock timeout for the migration of every role" 'value: "11"'
for value in 16 17 18 21 22 23 24; do
  expect 1 "a database setting of its own" "value: \"$value\""
done

exit "$failed"
