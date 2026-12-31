#!/usr/bin/env bash
# Checks how the chart brings the search engine in (docs/specification.md 5.11): not at all by default, as a pod of its
# own, or as an existing one outside the chart, but never both; that only api and worker know it, with credentials from
# a Secret, and only they reach the pod; that no address with credentials gets through; and that the user of the pod may
# touch only the indexes of the application. Whether it then finds parts of words is for the browser tests.
# Usage: chart-opensearch.sh <helm command>
set -euo pipefail

helm=$1
failed=0
profile=.infra/values-production.yaml
bundled=(--set opensearch.enabled=true)
external=(--set externalOpensearch.url=https://opensearch.example:9200)
roles=templates/server.yaml
pod=templates/opensearch.yaml
policies=templates/network-policies.yaml

fail() {
  echo "chart-opensearch: $what: $1" >&2
  failed=1
}

render() {
  # shellcheck disable=SC2086 # the helm command is a word list on purpose
  $helm template nacho .infra --namespace nacho --set checkAPIs=false --set smtp.host=smtp.nacho.example "$@" 2>&1
}

# rendered <template> [helm arguments]: what the chart renders from one template, in $out.
rendered() {
  local template=$1
  shift
  if ! out=$(render "$@" --show-only "$template"); then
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

# known_to <role>...: exactly these roles get address, user and password, from this Secret.
known_to() {
  local secret=$1 role want part
  shift
  for role in api realtime worker; do
    part=$(awk -v name="  name: nacho-$role" '/^---/ { on = 0 } $0 == name { on = 1 } on' <<<"$out")
    want=0
    [[ " $* " == *" $role "* ]] && want=1
    for entry in "NACHO_OPENSEARCH_USER $secret username" "NACHO_OPENSEARCH_PASSWORD $secret password"; do
      read -r variable name key <<<"$entry"
      got=$(grep -F -A3 -e "- name: $variable" <<<"$part" | grep -c -F "name: \"$name\", key: $key" || true)
      [ "$got" = "$want" ] || fail "$role takes $variable from $name $got times, want $want"
    done
    got=$(grep -c -F -e '- name: NACHO_OPENSEARCH_URL' <<<"$part" || true)
    [ "$got" = "$want" ] || fail "$role has the address $got times, want $want"
  done
}

# refused <description> <reason> [helm arguments]: the chart does not render, for this reason, and the message repeats
# no password.
refused() {
  what=$1
  local reason=$2 message
  shift 2
  if message=$(render "$@"); then
    fail "rendered, want a refusal"
  elif ! grep -q -F -e "$reason" <<<"$message"; then
    fail "refused for another reason: $message"
  elif grep -q -F -e hunter2 <<<"$message"; then
    fail "the refusal repeats the password"
  fi
}

for case in "the defaults" "the production profile --values $profile"; do
  what="${case%% --*}"
  read -r -a args <<<"${case#"$what"}"
  # An array without entries is an unset variable to the bash of macOS.
  if ! out=$(render ${args[@]+"${args[@]}"}); then fail "does not render"; fi
  got=$(grep -c -i opensearch <<<"$out" || true)
  [ "$got" = 0 ] || fail "$got lines about OpenSearch, want none"
done

what="bundled"
rendered "$roles" --values "$profile" "${bundled[@]}"
known_to nacho-opensearch api worker
lines 2 'value: "http://nacho-opensearch:9200"'
lines 0 'NACHO_OPENSEARCH_INDEX_PREFIX'
rendered "$pod" --values "$profile" "${bundled[@]}"
lines 1 'discovery.type: single-node'
lines 0 'privileged'
# Pod Security "restricted" takes the pod only if both of its containers say so.
lines 2 'allowPrivilegeEscalation: false'
lines 2 'readOnlyRootFilesystem: true'
lines 1 'index_patterns: ["nacho-messages*"]'
lines 1 'whenDeleted: Delete'
rendered "$policies" --values "$profile" "${bundled[@]}"
got=$(awk '/^---/ { on = 0 } $0 == "  name: nacho-opensearch" { on = 1 } on' <<<"$out" |
  awk '/^  ingress:/ { on = 1 } on' | sed -n 's/^ *app.kubernetes.io\/component: //p' | sort | tr '\n' ' ')
[ "$got" = "api worker " ] || fail "the pod lets in '$got', want 'api worker '"

what="bundled, a Secret under another name"
rendered "$roles" --values "$profile" "${bundled[@]}" --set secrets.opensearch=search
known_to search api worker
rendered "$pod" --values "$profile" "${bundled[@]}" --set secrets.opensearch=search
lines 2 'name: "search"'

what="external"
rendered "$roles" --values "$profile" "${external[@]}" --set externalOpensearch.indexPrefix=chat
known_to nacho-opensearch api worker
lines 2 'value: "https://opensearch.example:9200"'
lines 2 'value: "chat"'
rendered "$policies" --values "$profile" "${external[@]}"
lines 0 opensearch
if render --values "$profile" "${external[@]}" --show-only "$pod" >/dev/null; then
  fail "the chart brings a pod although an existing OpenSearch is named"
fi

for case in "0 none" "1 bundled ${bundled[*]}" "1 external ${external[*]}"; do
  read -r -a args <<<"$case"
  what="External Secrets, ${args[1]}"
  rendered templates/external-secrets.yaml --values "$profile" --set externalSecrets.enabled=true "${args[@]:2}"
  lines "${args[0]}" 'key: "nacho/nacho-opensearch"'
done

refused "both at once" "the search engine is either the chart's or an existing one" "${bundled[@]}" "${external[@]}"
refused "credentials in the address" "externalOpensearch.url carries credentials" \
  --set externalOpensearch.url=https://nacho:hunter2@opensearch.example:9200
refused "credentials in an address with another scheme" "externalOpensearch.url carries credentials" \
  --set externalOpensearch.url=tcp://nacho:hunter2@opensearch.example:9200
refused "another scheme" "externalOpensearch/url" --set externalOpensearch.url=opensearch.example:9200
refused "a prefix with a wildcard" "externalOpensearch/indexPrefix" "${external[@]}" \
  --set externalOpensearch.indexPrefix='nacho*'
refused "a pod without a limit for its memory" "opensearch/resources/limits" "${bundled[@]}" \
  --set opensearch.resources.limits.memory=null

exit "$failed"
