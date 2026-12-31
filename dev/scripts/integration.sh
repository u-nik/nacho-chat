#!/bin/sh
# Integration tests of the server against real PostgreSQL, NATS, an S3 object storage (RustFS, as in the
# chart), clamd and OpenSearch: starts all five as throwaway containers on free ports of the machine, runs the tests
# and cleans up. Further arguments go to `go test`,
# for example `-run TestName ./internal/auth/`.
#
# NACHO_TEST_PARALLEL is how many tests of one package run at once. They wait more than they compute, so it may be more
# than there are processors; what bounds it is how many databases PostgreSQL works on at once: on a laptop with ten
# processors, sixteen took longer than eight. CI sets it on its own.
set -eu

parallel=${NACHO_TEST_PARALLEL:-8}

cd "$(git rev-parse --show-toplevel)"

postgres_image=postgres:18.4-alpine
nats_image=nats:2.15.3-alpine
# The chart's image of that name.
chart_image() {
  sed -n "/^$1:\$/,/^  image:/s/^  image: //p" .infra/files/image-values.yaml | grep . ||
    { echo "integration.sh: .infra/files/image-values.yaml names no image under $1" >&2; exit 1; }
}
object_store_image=$(chart_image objectStore)
# The same version as in the chart, without the ClamAV signatures: only the EICAR test signature applies.
clamd_image=$(chart_image clamav)
clamd_image=${clamd_image%@*}_base
# Another one tries another version, such as the oldest that Nacho supports (specification 5.11).
search_image=${NACHO_TEST_OPENSEARCH_IMAGE:-$(chart_image opensearch)}
postgres=nacho-test-postgres-$$
nats=nacho-test-nats-$$
object_store=nacho-test-object-store-$$
clamd=nacho-test-clamd-$$
search=nacho-test-opensearch-$$
# Applies only to the throwaway containers of this run.
admin_password=nacho-test
object_store_key=nacho-test
object_store_secret=nacho-test-object-store

cleanup() {
  docker rm --force --volumes "$postgres" "$nats" "$object_store" "$clamd" "$search" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# Nothing outlives the containers, so what PostgreSQL and the object storage write stays in memory (--tmpfs) and nobody
# waits for the disk: with a database per test, those waits are most of what creating and dropping them costs. And with
# other work keeping the disk busy, RustFS answered 503 ServiceUnavailable: a write that waits for the disk holds its
# locks meanwhile, and RustFS gives up waiting for one after five seconds.
# Every test holds the connections of a whole server, hence so many. Each of them signs in, and hashing the password
# 4096 times took the tests a tenth of their processor time.
docker run --detach --name "$postgres" --publish 127.0.0.1::5432 --tmpfs /var/lib/postgresql \
  --env POSTGRES_PASSWORD="$admin_password" "$postgres_image" \
  -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=600 \
  -c scram_iterations=1 >/dev/null
# With JetStream: it holds who is online (specification 5.8). Without a volume, as in the cluster.
docker run --detach --name "$nats" --publish 127.0.0.1::4222 "$nats_image" --jetstream >/dev/null
# Its folder belongs to the user of the image. Without a log directory it writes its log where `docker logs` finds it,
# instead of into a file in the container.
docker run --detach --name "$object_store" --publish 127.0.0.1::9000 --tmpfs /data:uid=10001,gid=10001 \
  --env RUSTFS_VOLUMES=/data --env RUSTFS_ADDRESS=:9000 --env RUSTFS_CONSOLE_ENABLE=false --env RUSTFS_OBS_LOG_DIRECTORY= \
  --env RUSTFS_ACCESS_KEY="$object_store_key" --env RUSTFS_SECRET_KEY="$object_store_secret" \
  "$object_store_image" >/dev/null
# With the chart's settings (.infra/files/clamd.conf), as the image's user.
docker run --detach --name "$clamd" --publish 127.0.0.1::3310 --user 1000:1000 \
  --volume "$PWD/.infra/files/clamd.conf:/etc/nacho-clamav/clamd.conf:ro" \
  --volume "$PWD/.infra/files/clamav-test.hdb:/var/lib/nacho-clamav/nacho-test.hdb:ro" \
  --entrypoint clamd "$clamd_image" --config-file=/etc/nacho-clamav/clamd.conf >/dev/null
# Without the plugin that asks for a login and encrypts: both take certificates, and the tests of the local cluster have
# them. A small heap is enough, because every test writes a handful of messages.
docker run --detach --name "$search" --publish 127.0.0.1::9200 --tmpfs /usr/share/opensearch/data:uid=1000,gid=1000 \
  --env discovery.type=single-node --env DISABLE_INSTALL_DEMO_CONFIG=true --env DISABLE_SECURITY_PLUGIN=true \
  --env OPENSEARCH_JAVA_OPTS="-Xms512m -Xmx512m" "$search_image" >/dev/null

host_port() {
  docker port "$1" "$2" | head -n 1 | sed 's/.*://'
}
postgres_port=$(host_port "$postgres" 5432/tcp)
nats_port=$(host_port "$nats" 4222/tcp)
object_store_port=$(host_port "$object_store" 9000/tcp)
clamd_port=$(host_port "$clamd" 3310/tcp)
search_port=$(host_port "$search" 9200/tcp)

# Over TCP: on the first start, a server runs briefly that only listens on the socket.
tries=0
until docker exec "$postgres" pg_isready --quiet --host 127.0.0.1 --username postgres; do
  tries=$((tries + 1))
  if [ "$tries" -ge 60 ]; then
    echo "integration.sh: PostgreSQL is not ready after 60 s" >&2
    docker logs --tail 20 "$postgres" >&2
    exit 1
  fi
  sleep 1
done

tries=0
until curl --silent --fail --output /dev/null "http://127.0.0.1:$object_store_port/health"; do
  tries=$((tries + 1))
  if [ "$tries" -ge 60 ]; then
    echo "integration.sh: the object storage is not ready after 60 s" >&2
    docker logs --tail 20 "$object_store" >&2
    exit 1
  fi
  sleep 1
done

tries=0
until docker exec "$clamd" clamdscan --config-file=/etc/nacho-clamav/clamd.conf --ping 1 >/dev/null 2>&1; do
  tries=$((tries + 1))
  if [ "$tries" -ge 60 ]; then
    echo "integration.sh: clamd is not ready after 60 s" >&2
    docker logs --tail 20 "$clamd" >&2
    exit 1
  fi
  sleep 1
done

tries=0
until curl --silent --fail --output /dev/null "http://127.0.0.1:$search_port/_cluster/health?wait_for_status=yellow&timeout=1s"; do
  tries=$((tries + 1))
  if [ "$tries" -ge 90 ]; then
    echo "integration.sh: OpenSearch is not ready after 90 s" >&2
    docker logs --tail 20 "$search" >&2
    exit 1
  fi
  sleep 1
done

cd apps/server
[ "$#" -gt 0 ] || set -- ./...
failed=0
# The limit is per package and ends a test that hangs, with the list of what was running. internal/api, the longest,
# took between five and ten minutes with -race on the CI runners (#346): go test's own limit of ten was too few for a
# slow one. The job in .github/workflows/ci.yml has to last longer than this limit and all that comes before the last
# package. With few tests at once it needs more: `-timeout 30m ./...`. Arguments given to this script come later and win.
NACHO_TEST_DB_HOST=127.0.0.1 \
NACHO_TEST_DB_PORT="$postgres_port" \
NACHO_TEST_DB_ADMIN_PASSWORD="$admin_password" \
NACHO_TEST_NATS_URL="nats://127.0.0.1:$nats_port" \
NACHO_TEST_S3_ENDPOINT="http://127.0.0.1:$object_store_port" \
NACHO_TEST_S3_ACCESS_KEY="$object_store_key" \
NACHO_TEST_S3_SECRET_KEY="$object_store_secret" \
NACHO_TEST_CLAMD_ADDRESS="127.0.0.1:$clamd_port" \
NACHO_TEST_OPENSEARCH_URL="http://127.0.0.1:$search_port" \
  go test -tags integration -race -count=1 -timeout 15m -parallel "$parallel" "$@" || failed=$?

# It logs only warnings and errors: why it answered 503, for example.
if [ "$failed" -ne 0 ]; then
  echo "integration.sh: the tests failed; the log of the object storage:" >&2
  docker logs --tail 100 "$object_store" >&2
  exit "$failed"
fi
