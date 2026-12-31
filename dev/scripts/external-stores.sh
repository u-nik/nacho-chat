#!/usr/bin/env bash
# Brings up what tests/chart/external.yaml expects outside the chart (docs/specification.md 7.5, 7.6), in a namespace
# of its own: PostgreSQL 17 with TLS and the logins of 7.4, NATS with JetStream, TLS and a user, an S3 service for
# files with the bucket and the CORS rule of 7.1, one for the backups and the offsite copy with their buckets, clamd with
# the test signature, and OpenSearch with TLS and a user (dev/install/stores.yaml). Logins and keys are those of the Secrets the chart reads in the
# application's namespace (dev/manifests/secrets.yaml), so that both ends match.
# Usage: external-stores.sh <kubeconfig> <context> <namespace of the stores> <namespace of the application> <ca.pem>
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

kubeconfig=$1
context=$2
stores=$3
app=$4
ca=$5
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context")

# The application and the files as the browser reaches them (dev/values.local.yaml, tests/chart/install/external.yaml).
origin=https://app.nacho.localhost:8443
files_host=files.nacho.localhost
files=https://$files_host:8443
bucket=nacho
region=us-east-1

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

"${kubectl[@]}" create namespace "$stores" --dry-run=client -o yaml | "${kubectl[@]}" apply -f -
"${kubectl[@]}" label namespace "$stores" --overwrite \
  pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/warn=restricted
"${kubectl[@]}" --namespace "$app" apply -f dev/manifests/secrets.yaml

# A field of a Secret of the application, into a file of the directory $1 under the name $2. Values go through files,
# never through a command line.
field() {
  local dir=$1 key=$2 secret=$3 secret_key=$4
  mkdir -p "$work/$dir"
  "${kubectl[@]}" --namespace "$app" get secret "$secret" -o "jsonpath={.data.$secret_key}" | base64 --decode >"$work/$dir/$key"
  [ -s "$work/$dir/$key" ] || {
    echo "external-stores.sh: the Secret $secret in $app has no $secret_key" >&2
    exit 1
  }
}
# A Secret in the namespace of the stores with one key per file of the directory $1.
secret_from() {
  "${kubectl[@]}" --namespace "$stores" create secret generic "$2" --from-file "$work/$1" --dry-run=client -o yaml |
    "${kubectl[@]}" apply -f -
}

field postgres MIGRATE_USER nacho-db-migrate username
field postgres MIGRATE_PASSWORD nacho-db-migrate password
field postgres APP_USER nacho-db-app username
field postgres APP_PASSWORD nacho-db-app password
# The administrator only creates the logins; nobody else uses it.
openssl rand -hex 24 | tr -d '\n' >"$work/postgres/POSTGRES_PASSWORD"
secret_from postgres postgres
field object-store accessKey nacho-object-store accessKey
field object-store secretKey nacho-object-store secretKey
secret_from object-store object-store
# The offsite copy goes into a bucket of the backup storage, with its keys (dev/manifests/secrets.yaml).
field backup-store accessKey nacho-backup-store accessKey
field backup-store secretKey nacho-backup-store secretKey
secret_from backup-store backup-store

# A certificate of its own: with sslmode=require, the clients encrypt without checking it.
openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj "/CN=postgres.$stores.svc" \
  -keyout "$work/tls.key" -out "$work/tls.crt" 2>/dev/null
"${kubectl[@]}" --namespace "$stores" create secret tls postgres-tls --cert "$work/tls.crt" --key "$work/tls.key" \
  --dry-run=client -o yaml | "${kubectl[@]}" apply -f -
# NATS: the user the roles sign in as, in quotes (dev/install/stores.yaml), and a certificate of the local authority,
# which the roles check against the bundle in extraCA (dev/values.local.yaml).
field nats-login user nacho-nats username
field nats-login password nacho-nats password
mkdir "$work/nats"
printf "'%s'" "$(cat "$work/nats-login/user")" >"$work/nats/NATS_USER"
printf "'%s'" "$(cat "$work/nats-login/password")" >"$work/nats/NATS_PASSWORD"
secret_from nats nats
mkcert -cert-file "$work/nats.crt" -key-file "$work/nats.key" "nats.$stores.svc" 2>/dev/null
"${kubectl[@]}" --namespace "$stores" create secret tls nats-tls --cert "$work/nats.crt" --key "$work/nats.key" \
  --dry-run=client -o yaml | "${kubectl[@]}" apply -f -
# The chart's settings for clamd and its test signature.
"${kubectl[@]}" --namespace "$stores" create configmap clamd --from-file .infra/files/clamd.conf \
  --from-file nacho-test.hdb=.infra/files/clamav-test.hdb --dry-run=client -o yaml | "${kubectl[@]}" apply -f -

# OpenSearch: the user of the application with the rights the documentation names, which are those of the chart's own
# OpenSearch, put together by its script; and a certificate of the local authority, checked like that of NATS.
field opensearch SEARCH_USER nacho-opensearch username
field opensearch SEARCH_PASSWORD nacho-opensearch password
secret_from opensearch opensearch
mkdir "$work/opensearch-tls"
mkcert -cert-file "$work/opensearch-tls/tls.crt" -key-file "$work/opensearch-tls/tls.key" "opensearch.$stores.svc" 2>/dev/null
cp "$ca" "$work/opensearch-tls/ca.crt"
secret_from opensearch-tls opensearch-tls
"${kubectl[@]}" --namespace "$stores" create configmap opensearch --from-file .infra/files/opensearch/prepare.sh \
  --from-file .infra/files/opensearch/security/config.yml --from-file .infra/files/opensearch/security/roles.yml \
  --from-file dev/install/opensearch.yml --dry-run=client -o yaml | "${kubectl[@]}" apply -f -

"${kubectl[@]}" --namespace "$stores" apply -f dev/install/stores.yaml
for workload in deployment/postgres statefulset/nats deployment/object-store deployment/backup-store deployment/clamd \
  deployment/opensearch; do
  "${kubectl[@]}" --namespace "$stores" rollout status "$workload" --timeout 5m
done
"${kubectl[@]}" --namespace "$stores" wait --for=condition=Complete job/backup-buckets --timeout 5m

# The bucket for files and the CORS rule, as whoever runs the installation sets them up at their S3 service: through
# the Ingress, as the browser reaches it. The keys go to curl in a file of options, not on its command line.
printf 'user = "%s:%s"\n' "$(cat "$work/object-store/accessKey")" "$(cat "$work/object-store/secretKey")" >"$work/curl"
s3() {
  curl --silent --show-error --fail --config "$work/curl" --cacert "$ca" --resolve "$files_host:8443:127.0.0.1" \
    --aws-sigv4 "aws:amz:$region:s3" "$@"
}
cors="<CORSConfiguration xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\"><CORSRule><AllowedOrigin>$origin</AllowedOrigin>"
cors+="<AllowedMethod>PUT</AllowedMethod><AllowedHeader>content-type</AllowedHeader><AllowedHeader>if-none-match</AllowedHeader>"
cors+="<MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>"
# Traefik routes the new Ingress within seconds. 409: the bucket is there from an earlier run of this script.
for ((tries = 0; ; tries++)); do
  answer=$(s3 --request PUT --output /dev/null --write-out '%{http_code} %{errormsg}' "$files/$bucket" 2>/dev/null || true)
  case "${answer%% *}" in
    200 | 409) break ;;
  esac
  if [ "$tries" -ge 30 ]; then
    echo "external-stores.sh: no bucket at $files after 30 attempts (last answer: ${answer:-none})" >&2
    exit 1
  fi
  sleep 2
done
s3 --request PUT --output /dev/null "$files/$bucket?cors" --header 'Content-Type: application/xml' \
  --header "Content-MD5: $(printf '%s' "$cors" | openssl md5 -binary | base64)" --data-binary "$cors"
# What the browser asks before an upload, and only the application's origin gets a yes.
allowed=$(curl --silent --show-error --cacert "$ca" --resolve "$files_host:8443:127.0.0.1" --request OPTIONS \
  --header "Origin: $origin" --header 'Access-Control-Request-Method: PUT' \
  --header 'Access-Control-Request-Headers: content-type,if-none-match' --dump-header - --output /dev/null \
  "$files/$bucket/preflight" | tr -d '\r' | { grep -i '^access-control-allow-origin:' || true; } | sed 's/^[^:]*: *//')
if [ "$allowed" != "$origin" ]; then
  echo "external-stores.sh: the bucket does not allow uploads from $origin (Access-Control-Allow-Origin: ${allowed:-none})" >&2
  exit 1
fi
echo "External data stores ready in the namespace $stores."
