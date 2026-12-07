#!/bin/bash
# Probt die Wiederherstellung der Datenbank (docs/spezifikation.md 7.4): Ein Zeichen im Original, dann eine
# Wegwerf-Kopie aus der Sicherung, die das Zeichen tragen muss, und alles zusammen in höchstens MAX_SECONDS.
# Scheitert etwas, endet der Job mit einem Fehler; daran hängt der Alarm. Die Kopie geht in jedem Fall wieder.
#
# Umgebung: ORIGIN_HOST, COPY (Name der Kopie), MAX_SECONDS, MIGRATE_USER, MIGRATE_PASSWORD, KEYCLOAK_USER,
# KEYCLOAK_PASSWORD, REALM; das Manifest der Kopie liegt unter /etc/nacho-restore/cluster.yaml, kubectl unter
# /tools.
set -euo pipefail
export PATH="/tools:$PATH"

log() { echo "$(date -u +%FT%TZ) $*"; }
fail() {
  log "FEHLER: $*" >&2
  exit 1
}

# Eine Abfrage über das Netz: Host, Datenbank, Login, Passwort, SQL.
sql() { PGPASSWORD=$4 PGOPTIONS='-c client_min_messages=warning' psql -X -q -tA -v ON_ERROR_STOP=1 -h "$1" -d "$2" -U "$3" -c "$5"; }
origin() { sql "$ORIGIN_HOST" nacho "$MIGRATE_USER" "$MIGRATE_PASSWORD" "$1"; }

remove_copy() { kubectl delete cluster "$COPY" --ignore-not-found --wait --timeout=5m >/dev/null; }
# Bleibt die Kopie liegen, belegt sie Speicher wie das Original: Auch das ist ein Fehler.
cleanup() {
  local status=$?
  if ! remove_copy; then
    log "FEHLER: die Kopie $COPY ließ sich nicht entfernen" >&2
    status=1
  fi
  exit "$status"
}
trap cleanup EXIT

# Was ein früherer Lauf liegen ließ.
remove_copy

# Das Zeichen liegt in einem eigenen Schema, das die Anwendung nicht kennt. Es reicht ein Jahr zurück.
mark=$(origin "create schema if not exists nacho_restore_check;
  create table if not exists nacho_restore_check.marks (at timestamptz primary key);
  delete from nacho_restore_check.marks where at < now() - interval '1 year';
  insert into nacho_restore_check.marks values (clock_timestamp()) returning at")
segment=$(origin "select pg_walfile_name(pg_current_wal_lsn())")
version=$(origin "select max(version_id) from goose_db_version")
log "Zeichen $mark gesetzt, Schema in Version $version; warte, bis das WAL $segment archiviert ist"

# Spätestens nach archive_timeout (fünf Minuten) schließt PostgreSQL den Abschnitt und gibt ihn ab.
deadline=$((SECONDS + 900))
until [ "$(origin "select coalesce(last_archived_wal ~ '^[0-9A-F]{24}$' and last_archived_wal >= '$segment', false) from pg_stat_archiver")" = t ]; do
  [ "$SECONDS" -lt "$deadline" ] || fail "das WAL $segment ist nach 15 Minuten nicht archiviert"
  sleep 10
done

log "lege $COPY aus der Sicherung an"
started=$SECONDS
kubectl apply -f /etc/nacho-restore/cluster.yaml >/dev/null
kubectl wait "cluster/$COPY" --for=condition=Ready --timeout="${MAX_SECONDS}s" >/dev/null ||
  fail "die Kopie ist nach $MAX_SECONDS Sekunden nicht bereit"

copy="$COPY-rw"
[ "$(sql "$copy" nacho "$MIGRATE_USER" "$MIGRATE_PASSWORD" "select count(*) from nacho_restore_check.marks where at = '$mark'")" = 1 ] ||
  fail "der Kopie fehlt das Zeichen $mark: Sie reicht nicht bis ans Ende des archivierten WAL"
[ "$(sql "$copy" nacho "$MIGRATE_USER" "$MIGRATE_PASSWORD" "select max(version_id) from goose_db_version")" = "$version" ] ||
  fail "das Schema der Kopie hat nicht die Version $version"
[ "$(sql "$copy" keycloak "$KEYCLOAK_USER" "$KEYCLOAK_PASSWORD" "select count(*) from realm where name = '$REALM'")" = 1 ] ||
  fail "der Kopie fehlt der Realm $REALM von Keycloak"

duration=$((SECONDS - started))
[ "$duration" -le "$MAX_SECONDS" ] || fail "die Wiederherstellung dauerte $duration Sekunden, erlaubt sind $MAX_SECONDS"
log "wiederhergestellt und geprüft in $duration Sekunden"
