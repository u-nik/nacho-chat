#!/bin/sh
# Integrationstests des Servers gegen echtes PostgreSQL, NATS, einen S3-Objektspeicher (RustFS, wie im
# Chart) und clamd: startet alle vier als Wegwerf-Container auf freien Ports des Rechners, lässt die Tests
# laufen und räumt auf. Weitere Argumente gehen an `go test`,
# etwa `-run TestName ./internal/auth/`.
set -eu

cd "$(git rev-parse --show-toplevel)"

postgres_image=postgres:18.4-alpine
nats_image=nats:2.15.3-alpine
object_store_image=rustfs/rustfs:1.0.7
# Dieselbe Fassung wie im Chart, ohne die Signaturen von ClamAV: Es gilt nur die Testsignatur EICAR.
clamd_image=clamav/clamav-debian:1.5.5_base
postgres=nacho-test-postgres-$$
nats=nacho-test-nats-$$
object_store=nacho-test-object-store-$$
clamd=nacho-test-clamd-$$
# Gilt nur für die Wegwerf-Container dieses Laufs.
admin_password=nacho-test
object_store_key=nacho-test
object_store_secret=nacho-test-object-store

cleanup() {
  docker rm --force --volumes "$postgres" "$nats" "$object_store" "$clamd" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM

docker run --detach --name "$postgres" --publish 127.0.0.1::5432 \
  --env POSTGRES_PASSWORD="$admin_password" "$postgres_image" >/dev/null
# Mit JetStream: Darin liegt, wer online ist (Spezifikation 5.8). Ohne Volume, wie im Cluster.
docker run --detach --name "$nats" --publish 127.0.0.1::4222 "$nats_image" --jetstream >/dev/null
# Ohne Volume: Die Objekte eines Laufs verschwinden mit dem Container.
docker run --detach --name "$object_store" --publish 127.0.0.1::9000 \
  --env RUSTFS_VOLUMES=/data --env RUSTFS_ADDRESS=:9000 --env RUSTFS_CONSOLE_ENABLE=false \
  --env RUSTFS_ACCESS_KEY="$object_store_key" --env RUSTFS_SECRET_KEY="$object_store_secret" \
  "$object_store_image" >/dev/null
# Mit den Einstellungen des Chart (.infra/files/clamd.conf), als Nutzer des Image.
docker run --detach --name "$clamd" --publish 127.0.0.1::3310 --user 1000:1000 \
  --volume "$PWD/.infra/files/clamd.conf:/etc/nacho-clamav/clamd.conf:ro" \
  --volume "$PWD/.infra/files/clamav-test.hdb:/var/lib/nacho-clamav/nacho-test.hdb:ro" \
  --entrypoint clamd "$clamd_image" --config-file=/etc/nacho-clamav/clamd.conf >/dev/null

host_port() {
  docker port "$1" "$2" | head -n 1 | sed 's/.*://'
}
postgres_port=$(host_port "$postgres" 5432/tcp)
nats_port=$(host_port "$nats" 4222/tcp)
object_store_port=$(host_port "$object_store" 9000/tcp)
clamd_port=$(host_port "$clamd" 3310/tcp)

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

tries=0
until curl --silent --fail --output /dev/null "http://127.0.0.1:$object_store_port/health"; do
  tries=$((tries + 1))
  if [ "$tries" -ge 60 ]; then
    echo "integration.sh: Der Objektspeicher ist nach 60 s nicht bereit" >&2
    docker logs --tail 20 "$object_store" >&2
    exit 1
  fi
  sleep 1
done

tries=0
until docker exec "$clamd" clamdscan --config-file=/etc/nacho-clamav/clamd.conf --ping 1 >/dev/null 2>&1; do
  tries=$((tries + 1))
  if [ "$tries" -ge 60 ]; then
    echo "integration.sh: clamd ist nach 60 s nicht bereit" >&2
    docker logs --tail 20 "$clamd" >&2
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
NACHO_TEST_S3_ENDPOINT="http://127.0.0.1:$object_store_port" \
NACHO_TEST_S3_ACCESS_KEY="$object_store_key" \
NACHO_TEST_S3_SECRET_KEY="$object_store_secret" \
NACHO_TEST_CLAMD_ADDRESS="127.0.0.1:$clamd_port" \
  go test -tags integration -race -count=1 "$@"
