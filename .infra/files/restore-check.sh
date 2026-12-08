#!/bin/bash
# Rehearses restoring the database (docs/specification.md 7.4): a mark in the original, then a throwaway copy
# from the backup that must carry the mark, and all of it in at most MAX_SECONDS. If anything fails, the job
# ends with an error; the alert depends on that. The copy is removed in every case.
#
# Environment: ORIGIN_HOST, COPY (name of the copy), MAX_SECONDS, MIGRATE_USER, MIGRATE_PASSWORD, and with the
# bundled Keycloak KEYCLOAK_USER, KEYCLOAK_PASSWORD, REALM; the manifest of the copy is at
# /etc/nacho-restore/cluster.yaml, kubectl is in /tools.
set -euo pipefail
export PATH="/tools:$PATH"

log() { echo "$(date -u +%FT%TZ) $*"; }
fail() {
  log "ERROR: $*" >&2
  exit 1
}

# A query over the network: host, database, login, password, SQL.
sql() { PGPASSWORD=$4 PGOPTIONS='-c client_min_messages=warning' psql -X -q -tA -v ON_ERROR_STOP=1 -h "$1" -d "$2" -U "$3" -c "$5"; }
origin() { sql "$ORIGIN_HOST" nacho "$MIGRATE_USER" "$MIGRATE_PASSWORD" "$1"; }

remove_copy() { kubectl delete cluster "$COPY" --ignore-not-found --wait --timeout=5m >/dev/null; }
# If the copy stays behind, it takes up as much storage as the original: that is an error too.
cleanup() {
  local status=$?
  if ! remove_copy; then
    log "ERROR: the copy $COPY could not be removed" >&2
    status=1
  fi
  exit "$status"
}
trap cleanup EXIT

# Whatever an earlier run left behind.
remove_copy

# The mark lives in a schema of its own that the application does not know. It reaches back one year.
mark=$(origin "create schema if not exists nacho_restore_check;
  create table if not exists nacho_restore_check.marks (at timestamptz primary key);
  delete from nacho_restore_check.marks where at < now() - interval '1 year';
  insert into nacho_restore_check.marks values (clock_timestamp()) returning at")
segment=$(origin "select pg_walfile_name(pg_current_wal_lsn())")
version=$(origin "select max(version_id) from goose_db_version")
log "mark $mark set, schema at version $version; waiting until the WAL $segment is archived"

# After archive_timeout (five minutes) at the latest, PostgreSQL closes the segment and hands it off.
deadline=$((SECONDS + 900))
until [ "$(origin "select coalesce(last_archived_wal ~ '^[0-9A-F]{24}$' and last_archived_wal >= '$segment', false) from pg_stat_archiver")" = t ]; do
  [ "$SECONDS" -lt "$deadline" ] || fail "the WAL $segment is not archived after 15 minutes"
  sleep 10
done

log "creating $COPY from the backup"
started=$SECONDS
kubectl apply -f /etc/nacho-restore/cluster.yaml >/dev/null
kubectl wait "cluster/$COPY" --for=condition=Ready --timeout="${MAX_SECONDS}s" >/dev/null ||
  fail "the copy is not ready after $MAX_SECONDS seconds"

copy="$COPY-rw"
[ "$(sql "$copy" nacho "$MIGRATE_USER" "$MIGRATE_PASSWORD" "select count(*) from nacho_restore_check.marks where at = '$mark'")" = 1 ] ||
  fail "the copy lacks the mark $mark: it does not reach the end of the archived WAL"
[ "$(sql "$copy" nacho "$MIGRATE_USER" "$MIGRATE_PASSWORD" "select max(version_id) from goose_db_version")" = "$version" ] ||
  fail "the schema of the copy is not at version $version"
# An existing Keycloak keeps its database elsewhere: then there is no realm in this backup.
if [ -n "${KEYCLOAK_USER:-}" ]; then
  [ "$(sql "$copy" keycloak "$KEYCLOAK_USER" "$KEYCLOAK_PASSWORD" "select count(*) from realm where name = '$REALM'")" = 1 ] ||
    fail "the copy lacks the Keycloak realm $REALM"
fi

duration=$((SECONDS - started))
[ "$duration" -le "$MAX_SECONDS" ] || fail "the restore took $duration seconds, $MAX_SECONDS are allowed"
log "restored and checked in $duration seconds"
