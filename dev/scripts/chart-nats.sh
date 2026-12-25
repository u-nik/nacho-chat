#!/usr/bin/env bash
# Checks how the chart signs the roles in to NATS (docs/specification.md 5.8): the bundled one refuses whoever has no
# credentials, also as a further node, and gets them from the same Secret as the roles; its monitoring port answers only
# inside the pod; an external one takes a user with a password or a credentials file, over TLS too; no address with
# credentials gets through; and the subjects the chart allows are those the server uses. Whether NATS then does what its
# configuration says is for task test:nats, in a cluster.
# Usage: chart-nats.sh <helm command>
# shellcheck disable=SC2016 # $NACHO_… is what the configuration of NATS says, not a variable of this script
set -euo pipefail

helm=$1
failed=0
profile=.infra/values-production.yaml
external=(--set nats.enabled=false --set externalNats.url=tls://nats.example:4222)
config=charts/nats/templates/config-map.yaml
nodes=charts/nats/templates/stateful-set.yaml
roles=templates/server.yaml
policies=templates/network-policies.yaml

fail() {
  echo "chart-nats: $what: $1" >&2
  failed=1
}

# rendered <template> [helm arguments]: what the chart renders from one template, in $out.
rendered() {
  local template=$1
  shift
  # shellcheck disable=SC2086 # the helm command is a word list on purpose
  if ! out=$($helm template nacho .infra --namespace nacho --set checkAPIs=false --set smtp.host=smtp.nacho.example \
    "$@" --show-only "$template" 2>&1); then
    fail "$template does not render: $(tail -n 1 <<<"$out")"
    out=
  fi
}

# lines <count> <text>: so many lines of $out contain the text.
lines() {
  local got
  got=$(grep -c -F -e "$2" <<<"$out" || true)
  [ "$got" = "$1" ] || fail "$got lines with '$2', want $1"
}

# from_secret <count> <variable> <Secret> <key>: so many containers of $out take the variable from the Secret.
from_secret() {
  local got
  got=$({ grep -F -A5 -e "- name: $2" <<<"$out" | tr -d '\n" ' |
    grep -o -E "name:$2valueFrom:secretKeyRef:(\{name:$3,key:$4\}|key:${4}name:$3)" || true; } | wc -l | tr -d ' ')
  [ "$got" = "$1" ] || fail "$got containers take $2 from $3, $4, want $1"
}

# refused <description> <reason> [helm arguments]: the chart does not render, for this reason, and the message repeats
# no password.
refused() {
  what=$1
  local reason=$2 message
  shift 2
  # shellcheck disable=SC2086 # the helm command is a word list on purpose
  if message=$($helm template nacho .infra --namespace nacho --set checkAPIs=false --set smtp.host=smtp.nacho.example \
    "$@" 2>&1 >/dev/null); then
    fail "rendered, want a refusal"
  elif ! grep -q -F -e "$reason" <<<"$message"; then
    fail "refused for another reason: $message"
  elif grep -q -F -e hunter2 <<<"$message"; then
    fail "the refusal repeats the password"
  fi
}

what="bundled, one node"
rendered "$config"
lines 1 '"user": $NACHO_QUOTED_USERNAME'
lines 1 '"password": $NACHO_QUOTED_PASSWORD'
lines 2 '"allow": ['
lines 1 '"http": "127.0.0.1:8222"'
lines 0 '"cluster"'
rendered "$nodes"
from_secret 1 NACHO_FROM_SECRET_USERNAME nacho-nats username
from_secret 1 NACHO_FROM_SECRET_PASSWORD nacho-nats password
lines 3 'http://127.0.0.1:8222/healthz'
lines 0 'httpGet'
rendered "$roles"
from_secret 3 NACHO_NATS_USER nacho-nats username
from_secret 3 NACHO_NATS_PASSWORD nacho-nats password
lines 3 'value: "nats://nacho-nats:4222"'
lines 0 'NACHO_NATS_CREDENTIALS'

what="bundled, three nodes"
rendered "$config" --values "$profile"
lines 1 '"user": "nacho-node"'
lines 1 '"password": $NACHO_QUOTED_ROUTE_PASSWORD'
lines 1 '"routes": $NACHO_QUOTED_ROUTES'
lines 0 'nats://'
rendered "$nodes" --values "$profile"
from_secret 1 NACHO_FROM_SECRET_ROUTE_PASSWORD nacho-nats routePassword
# The addresses of the nodes, as the subchart writes them, with the password from the variable.
for node in 0 1 2; do
  lines 1 "nats://nacho-node:\$(NACHO_FROM_SECRET_ROUTE_PASSWORD)@nacho-nats-$node.nacho-nats-headless:6222"
done
rendered "$policies" --values "$profile"
lines 0 'port: 8222'
lines 0 'prom-metrics'

what="with the exporter for Prometheus"
rendered "$policies" --values "$profile" --set nats.promExporter.enabled=true
lines 1 'port: prom-metrics'
lines 0 'port: monitor'
# Pod Security "restricted" takes the pod only if every one of its three containers says so.
rendered "$nodes" --values "$profile" --set nats.promExporter.enabled=true
lines 3 'allowPrivilegeEscalation: false'

what="a monitoring port with TLS, meant for others"
tls=(--set nats.config.monitor.tls.enabled=true)
tls+=(--set nats.config.nats.tls.enabled=true --set nats.config.nats.tls.secretName=tls)
rendered "$config" --values "$profile" "${tls[@]}"
lines 0 '127.0.0.1:8222'
lines 1 '"cert_file"'
rendered "$policies" --values "$profile" "${tls[@]}"
lines 1 'port: monitor'

what="the first of the two steps, NATS lets everybody in"
rendered "$config" --values "$profile" --set nats.credentials.required=false
lines 0 'authorization'
lines 0 'NACHO_QUOTED'
lines 1 '"http": "127.0.0.1:8222"'
rendered "$nodes" --values "$profile" --set nats.credentials.required=false
lines 0 'NACHO_'
rendered "$roles" --values "$profile" --set nats.credentials.required=false
from_secret 3 NACHO_NATS_USER nacho-nats username
from_secret 3 NACHO_NATS_PASSWORD nacho-nats password

what="a Secret under another name"
rendered "$nodes" --values "$profile" --set nats.credentials.secret=events
from_secret 1 NACHO_FROM_SECRET_PASSWORD events password
from_secret 1 NACHO_FROM_SECRET_ROUTE_PASSWORD events routePassword
rendered "$roles" --values "$profile" --set nats.credentials.secret=events
from_secret 3 NACHO_NATS_PASSWORD events password

what="external, without credentials"
rendered "$roles" "${external[@]}"
lines 3 'value: "tls://nats.example:4222"'
lines 0 'NACHO_NATS_USER'
lines 0 'NACHO_NATS_CREDENTIALS'

what="external, a user with a password"
rendered "$roles" "${external[@]}" --set externalNats.auth=password
from_secret 3 NACHO_NATS_USER nacho-nats username
from_secret 3 NACHO_NATS_PASSWORD nacho-nats password
lines 0 'NACHO_NATS_CREDENTIALS'

what="external, a credentials file"
rendered "$roles" "${external[@]}" --set externalNats.auth=credentials --set secrets.nats=events
from_secret 3 NACHO_NATS_CREDENTIALS events credentials
lines 0 'NACHO_NATS_USER'

for case in "1 bundled" "0 external,without" "1 external,password --set externalNats.auth=password"; do
  read -r -a args <<<"$case"
  what="External Secrets, ${args[1]}"
  [[ ${args[1]} == external* ]] && args+=("${external[@]}")
  rendered templates/external-secrets.yaml --values "$profile" --set externalSecrets.enabled=true "${args[@]:2}"
  lines "${args[0]}" 'key: "nacho/nacho-nats"'
done

refused "credentials in the address" "externalNats.url carries credentials" \
  --set nats.enabled=false --set externalNats.url=nats://nacho:hunter2@nats.example:4222
refused "credentials in an address with another scheme" "externalNats.url carries credentials" \
  --set nats.enabled=false --set externalNats.url=tcp://nacho:hunter2@nats.example:4222
refused "another scheme" "externalNats/url" --set nats.enabled=false --set externalNats.url=https://nats.example
refused "an unknown way to sign in" "externalNats/auth" "${external[@]}" --set externalNats.auth=token
refused "the Secret of an external NATS with the bundled one" "set nats.credentials.secret" --set secrets.nats=events
refused "a misspelt switch" "nats/credentials" --set nats.credentials.require=false

# The test that compares what the chart allows with the subjects of the server, and with the operations guide. go test
# takes no notice of files outside its module and would repeat its last answer.
if ! (cd apps/server && go test -count=1 -run '^(TestTheChart|TestTheOperationsGuide)' ./internal/events); then
  failed=1
fi

exit "$failed"
