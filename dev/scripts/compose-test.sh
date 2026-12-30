#!/bin/sh
# Installs Nacho with Docker Compose as the guide says (.infra/compose, apps/docs/src/content/docs/en/installation/
# docker-compose.md), signs somebody in, uploads a file, backs the installation up, deletes it and restores it. Takes the
# name of the server's image; `task test:compose` builds it. The installation is a project of its own with ports of its
# own and goes at the end, so it touches no other one on the machine.
set -eu

image=${1:?usage: compose-test.sh <image of the server>}
cd "$(git rev-parse --show-toplevel)"
source=$PWD/.infra/compose
guide=$PWD/apps/docs/src/content/docs/en/installation
work=$(mktemp -d)
port=${NACHO_COMPOSE_PORT:-18443}
mail_port=${NACHO_COMPOSE_MAIL_PORT:-18025}
app=chat.nacho.localhost
files=files.nacho.localhost
export COMPOSE_PROJECT_NAME="nacho-compose-test-$$"
export COMPOSE_PROGRESS=quiet

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    docker compose ps --all >&2 || true
    docker compose logs --tail 30 >&2 || true
  fi
  docker compose down --volumes --timeout 5 >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
cd "$work"
trap cleanup EXIT
trap 'exit 130' INT TERM

fail() {
  echo "compose-test.sh: $1" >&2
  exit 1
}

# --- The guide's steps, with the image under test, a mailbox and ports that are free ---
cp "$source/compose.yaml" .
sed -e "s/^NACHO_APP_HOST=.*/NACHO_APP_HOST=$app/" -e "s/^NACHO_FILES_HOST=.*/NACHO_FILES_HOST=$files/" \
  -e 's/^NACHO_SMTP_HOST=.*/NACHO_SMTP_HOST=mailbox/' -e 's/^NACHO_SMTP_PORT=.*/NACHO_SMTP_PORT=1025/' \
  -e 's/^NACHO_SMTP_SECURITY=.*/NACHO_SMTP_SECURITY=none/' "$source/env.example" >.env
{
  for name in POSTGRES_PASSWORD NACHO_MIGRATE_DB_PASSWORD NACHO_DB_PASSWORD NACHO_NATS_PASSWORD \
    NACHO_S3_SECRET_KEY NACHO_CAPTCHA_KEY; do
    echo "$name=$(openssl rand -hex 20)"
  done
  echo "NACHO_SECRET_KEYS=$(openssl rand -base64 32)"
  echo "NACHO_PUSH_VAPID_PRIVATE_KEY=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
} >>.env
# A setting of the application, as the guide says.
echo "NACHO_APP_NAME=Compose test" >nacho.env
mailbox=$(sed -n 's/^ *image: \(.*mailpit:.*\)$/\1/p' "$source/../../dev/manifests/mailpit.yaml")
cat >compose.override.yaml <<YAML
services:
  caddy: { ports: !override ["127.0.0.1:$port:443"] }
  api: { image: "$image" }
  realtime: { image: "$image" }
  worker: { image: "$image" }
  migrate: { image: "$image" }
  mailbox: { image: "$mailbox", ports: ["127.0.0.1:$mail_port:8025"] }
YAML
docker compose up --detach --wait --wait-timeout 180 --quiet-pull

# --- What a browser does. Caddy signs the certificates of .localhost itself, hence --insecure ---
request() {
  curl --silent --show-error --insecure --max-time 20 --cookie cookies --cookie-jar cookies \
    --connect-to "$app:443:127.0.0.1:$port" --connect-to "$files:443:127.0.0.1:$port" "$@"
}
call() { # method, path, body, version of what it changes
  request --fail-with-body --request "$1" --header "Origin: https://$app" --header 'X-Nacho-Csrf: 1' \
    --header 'Content-Type: application/json' ${3:+--data "$3"} ${4:+--header "If-Match: $4"} "https://$app$2"
}
status() {
  request --output /dev/null --write-out '%{http_code}' "$@"
}
# Until the command succeeds, for at most 30 seconds.
eventually() {
  tries=0
  until "$@"; do
    tries=$((tries + 1))
    [ "$tries" -lt 30 ] || fail "still failing after 30 s: $*"
    sleep 1
  done
}

request "https://$app/manifest.webmanifest" | grep -q 'Compose test' || fail "nacho.env does not reach api"
# realtime refuses who is not signed in; api would answer 404.
case $(status --http1.1 --header 'Connection: Upgrade' --header 'Upgrade: websocket' --header 'Sec-WebSocket-Version: 13' \
  --header "Origin: https://$app" --header 'Sec-WebSocket-Key: x3JJHMbDL1EzLkh9GBhXDw==' "https://$app/ws") in
  401 | 403) ;;
  *) fail "/ws does not reach realtime" ;;
esac
[ "$(status "https://$files/")" = 404 ] || fail "the file host shows more than the bucket"
[ "$(status "https://$files/nacho/")" = 403 ] || fail "the bucket answers without a signed address"

mail_link() {
  link=$(curl --silent --fail "http://127.0.0.1:$mail_port/view/latest.txt" | grep -o 'create-password#.*' | tr -d '\r') &&
    [ -n "$link" ]
}
docker compose exec -T api /app/nacho account create anna@example.com
eventually mail_link
password=$(openssl rand -hex 16)
call POST /auth/passwords "{\"token\":\"${link#*#}\",\"password\":\"$password\"}" | jq -e .signedIn >/dev/null
version=$(request --head --request GET "https://$app/api/v1/account" | sed -n 's/^etag: //p' | tr -d '\r')
call PATCH /api/v1/account '{"name":"Anna"}' "$version" >/dev/null
space=$(call POST /api/v1/spaces '{"name":"Compose","slug":"compose"}' | jq -r .id)
channel=$(call POST "/api/v1/spaces/$space/channels" '{"name":"files"}' | jq -r .id)

# A file, as the browser uploads it: straight into the storage, with an address api has signed.
head -c 200000 /dev/urandom | base64 >upload.txt
size=$(wc -c <upload.txt | tr -d ' ')
created=$(call POST "/api/v1/spaces/$space/conversations/$channel/files" "{\"name\":\"upload.txt\",\"size\":$size}")
file=$(echo "$created" | jq -r .file.id)
echo "$created" | jq -r '.upload.headers | to_entries[] | "\(.key): \(.value)"' >headers
address=$(echo "$created" | jq -r .upload.url)
request --fail-with-body --dump-header answer --request PUT --header @headers --header "Origin: https://$app" \
  --data-binary @upload.txt "$address"
grep -qi "^access-control-allow-origin: https://$app" answer || fail "the storage does not let the application upload"
grep -qi '^x-content-type-options: nosniff' answer || fail "the file host sends no nosniff"
call PUT "/api/v1/spaces/$space/files/$file/completion" >/dev/null
downloads() {
  request --fail --location --output download.txt "https://$app/api/v1/spaces/$space/files/$file/content" 2>/dev/null &&
    cmp -s upload.txt download.txt
}
eventually downloads
echo "installed, signed in, uploaded a file"

# --- Backup and restore, as the guide says ---
# The script is the one the guide prints, and the restore starts from nothing but what it saved.
sed -n '/^   #!\/bin\/sh$/,/^   ```$/p' "$guide/backup.md" | sed -e '$d' -e 's/^   //' >backup.sh
sh backup.sh
docker compose down --volumes --timeout 10
rm download.txt
day=$(echo backup/*)
cp cookies upload.txt "$day/"
cd "$day"

docker compose up --detach --wait postgres
docker compose exec -T postgres pg_restore --username postgres --dbname nacho --exit-on-error <nacho.dump
docker compose run --rm --no-deps -T --entrypoint tar object-store -xf - -C /data <files.tar
docker compose up --detach --wait --wait-timeout 180
# The session, the message and the file of before.
eventually downloads
echo "backed up, deleted and restored"
