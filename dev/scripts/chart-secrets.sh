#!/usr/bin/env bash
# Checks which Secrets the job of secrets.generate creates (docs/specification.md 7.6): only those that need nothing
# but random values and that the other switches require, under the names from `secrets`; never one of an external
# service or of an existing Keycloak, nor one that only whoever runs the installation knows; and no job where External
# Secrets creates them or secrets.generate is off. Finally the server reads the plan of the defaults as the job does.
# Usage: chart-secrets.sh <helm command>
set -euo pipefail

helm=$1
failed=0
profile=.infra/values-production.yaml

# The release is nacho unless the variable release names another.
render() {
  # shellcheck disable=SC2086 # the helm command is a word list on purpose
  $helm template "${release:-nacho}" .infra --namespace nacho --set checkAPIs=false \
    --set smtp.host=smtp.nacho.example "$@"
}

# The plan the job gets in NACHO_SECRETS, as JSON.
plan() {
  render "$@" --show-only templates/secrets.yaml | grep -F -A1 'name: NACHO_SECRETS' | tail -n 1 \
    | sed -E -e 's/^ *value: "//' -e 's/"$//' -e 's/\\"/"/g'
}

# expect <names> <description> <helm arguments>...: the names of the Secrets in the plan, sorted.
expect() {
  local want=$1 what=$2
  shift 2
  local got
  got=$(plan "$@" | grep -o -E '"name":"[a-z0-9.-]+"' | cut -d '"' -f 4 | sort | tr '\n' ' ' | sed 's/ $//')
  if [ "$got" != "$want" ]; then
    echo "chart-secrets: $what: plans '$got', want '$want'" >&2
    failed=1
  fi
}

# expect_no_job <description> <helm arguments>...: the chart renders, without the job.
expect_no_job() {
  local what=$1 rendered
  shift
  if ! rendered=$(render "$@"); then
    echo "chart-secrets: $what: the chart does not render" >&2
    failed=1
  elif grep -q -F 'name: NACHO_SECRETS' <<<"$rendered"; then
    echo "chart-secrets: $what: the job is there, want none" >&2
    failed=1
  fi
}

bundled="nacho-app nacho-captcha nacho-db-app nacho-db-keycloak nacho-db-migrate nacho-keycloak-admin"
bundled="$bundled nacho-object-store nacho-push"
with_backup="nacho-app nacho-backup-store nacho-captcha nacho-db-app nacho-db-keycloak nacho-db-migrate"
with_backup="$with_backup nacho-keycloak-admin nacho-object-store nacho-push"
with_calls="nacho-app nacho-backup-store nacho-calls nacho-captcha nacho-db-app nacho-db-keycloak nacho-db-migrate"
with_calls="$with_calls nacho-keycloak-admin nacho-object-store nacho-push"
existing_keycloak="chat-nacho-app chat-nacho-backup-store chat-nacho-captcha chat-nacho-db-app chat-nacho-db-migrate"
existing_keycloak="$existing_keycloak chat-nacho-object-store chat-nacho-push"

expect "$bundled" "the defaults: everything bundled, without backup"
expect "$with_backup" "the production profile: the backup storage as well" --values "$profile"
expect "nacho-app nacho-captcha nacho-keycloak-admin nacho-push" \
  "every data store outside: none of their credentials" --values "$profile" --values tests/chart/external.yaml
expect "$with_calls" "the chart's media server: its key pair as well" --values "$profile" \
  --values tests/chart/calls.yaml
expect "$with_backup" "an existing media server: not its key pair" --values "$profile" \
  --values tests/chart/calls-external.yaml
release=chat expect "$existing_keycloak" \
  "an existing Keycloak: neither its admin nor its database; the captcha key goes into its realm" \
  --values "$profile" --values tests/chart/existing-keycloak.yaml --set externalSecrets.enabled=false
expect "chat-keys nacho-db-app nacho-db-migrate nacho-object-store" \
  "the names from secrets, and only what the switches require" \
  --set secrets.app=chat-keys --set keycloak.enabled=false --set keycloak.external.url=https://sso.nacho.example \
  --set push.enabled=false --set keycloak.captcha.enabled=false
# What only whoever runs the installation knows stays out, even where its switch is on.
expect "$with_backup" "never SMTP, the identity providers or the copy outside the cluster" \
  --values "$profile" --values docs/values.example.yaml --set externalSecrets.enabled=false --set smtp.auth=true \
  --set keycloak.identityProviders.google.enabled=true --set keycloak.identityProviders.google.clientId=nacho
# Several names for one Secret: created once with every field; two that need different values in it cannot share it.
expect "nacho-db-app nacho-db-keycloak nacho-db-migrate nacho-keycloak-admin nacho-keys nacho-object-store" \
  "one Secret for every random key" --set secrets.app=nacho-keys --set secrets.push=nacho-keys \
  --set secrets.captcha=nacho-keys
fields=$(plan --set secrets.app=nacho-keys --set secrets.push=nacho-keys --set secrets.captcha=nacho-keys \
  | grep -o -E '"(NACHO_[A-Z_]+|vapidPrivateKey|hmacKey)":' | sort -u | wc -l | tr -d ' ')
if [ "$fields" != 5 ]; then
  echo "chart-secrets: one Secret for every random key: $fields fields, want 5" >&2
  failed=1
fi
# One Secret for both storages, the file storage bundled or external: the application would hold the backup's keys.
for files in "objectStore.enabled=true" "objectStore.enabled=false,objectStore.external.endpoint=https://s3.example"; do
  if refusal=$(render --values "$profile" --set "$files" --set secrets.objectStore=nacho-stores \
    --set secrets.backupStore=nacho-stores 2>&1 >/dev/null); then
    echo "chart-secrets: one Secret for both storages ($files): rendered, want a refusal" >&2
    failed=1
  elif ! grep -q -F "is named for the file storage and the backup storage" <<<"$refusal"; then
    echo "chart-secrets: one Secret for both storages ($files): refused for another reason: $refusal" >&2
    failed=1
  fi
done
if refusal=$(render --set secrets.dbMigrate=nacho-db-app 2>&1 >/dev/null); then
  echo "chart-secrets: two logins in one Secret: rendered, want a refusal" >&2
  failed=1
elif ! grep -q -F "is named for two Secrets that both need username" <<<"$refusal"; then
  echo "chart-secrets: two logins in one Secret: refused for another reason: $refusal" >&2
  failed=1
fi
if refusal=$(render --set secrets.push=nacho-db-app 2>&1 >/dev/null); then
  echo "chart-secrets: Secrets of two types under one name: rendered, want a refusal" >&2
  failed=1
elif ! grep -q -F "is named for Secrets of the types" <<<"$refusal"; then
  echo "chart-secrets: Secrets of two types under one name: refused for another reason: $refusal" >&2
  failed=1
fi
expect_no_job "External Secrets creates every Secret" --values "$profile" --set externalSecrets.enabled=true
expect_no_job "secrets.generate off" --set secrets.generate=false

# The server reads the plan as the job does and then stops at the missing cluster: without the variables of a pod, also
# where this runs in one, so that it never creates a Secret anywhere. With calls, whose key pair only the chart's media
# server needs.
plan_of_profile=$(plan --values "$profile" --set calls.enabled=true)
if ! answer=$(cd apps/server && env -u KUBERNETES_SERVICE_HOST -u KUBERNETES_SERVICE_PORT \
  NACHO_SECRETS="$plan_of_profile" go run ./cmd/nacho secrets 2>&1); then
  if ! grep -q -F 'not in a pod' <<<"$answer"; then
    echo "chart-secrets: the server refuses the plan of the production profile: $answer" >&2
    failed=1
  fi
else
  echo "chart-secrets: nacho secrets succeeded outside a pod" >&2
  failed=1
fi

exit "$failed"
