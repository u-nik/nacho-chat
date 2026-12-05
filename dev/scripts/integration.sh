#!/bin/sh
# Integrationstests des Servers gegen echtes PostgreSQL und NATS: startet beide als Wegwerf-Container auf
# freien Ports des Rechners, lässt die Tests laufen und räumt auf. Weitere Argumente gehen an `go test`,
# etwa `-run TestName ./internal/auth/`.
set -eu

cd "$(git rev-parse --show-toplevel)"

postgres_image=postgres:18.4-alpine
nats_image=nats:2.15.3-alpine
postgres=nacho-test-postgres-$$
nats=nacho-test-nats-$$
# Gilt nur für den Wegwerf-Container dieses Laufs.
admin_password=nacho-test

cleanup() {
  docker rm --force --volumes "$postgres" "$nats" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM

docker run --detach --name "$postgres" --publish 127.0.0.1::5432 \
  --env POSTGRES_PASSWORD="$admin_password" "$postgres_image" >/dev/null
# Mit JetStream: Darin liegt, wer online ist (Spezifikation 5.8). Ohne Volume, wie im Cluster.
docker run --detach --name "$nats" --publish 127.0.0.1::4222 "$nats_image" --jetstream >/dev/null

host_port() {
  docker port "$1" "$2" | head -n 1 | sed 's/.*://'
}
postgres_port=$(host_port "$postgres" 5432/tcp)
nats_port=$(host_port "$nats" 4222/tcp)

# Über TCP: Beim ersten Start läuft kurz ein Server, der nur auf dem Socket hört.
tries=0
until docker exec "$postgres" pg_isready --quiet --host 127.0.0.1 --username postgres; do
  tries=$((tries + 1))
  if [ "$tries" -ge 60 ]; then
    echo "integration.sh: PostgreSQL ist nach 60 s nicht bereit" >&2
    docker logs --tail 20 "$postgres" >&2
    exit 1
  fi
  sleep 1
done

cd apps/server
[ "$#" -gt 0 ] || set -- ./...
NACHO_TEST_DB_HOST=127.0.0.1 \
NACHO_TEST_DB_PORT="$postgres_port" \
NACHO_TEST_DB_ADMIN_PASSWORD="$admin_password" \
NACHO_TEST_NATS_URL="nats://127.0.0.1:$nats_port" \
  go test -tags integration -race -count=1 "$@"
