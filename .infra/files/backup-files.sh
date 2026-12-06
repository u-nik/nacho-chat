#!/bin/sh
# Gleicht die Dateien in den Speicher der Sicherungen ab (docs/spezifikation.md 7.4). Objekte werden nie
# überschrieben: Was neu ist, kommt nach current/; was der Datei-Speicher nicht mehr hat, wandert nach
# deleted/<Tag> und bleibt dort RETENTION_DAYS Tage. Die Remotes files: und backup: kommen aus der Umgebung
# (RCLONE_CONFIG_*), ebenso FILES_BUCKET, BACKUP_BUCKET und RETENTION_DAYS.
set -eu

today=$(date -u +%F)
cutoff=$(date -u -d "@$(($(date +%s) - RETENTION_DAYS * 86400))" +%F)
current="backup:$BACKUP_BUCKET/current"
deleted="backup:$BACKUP_BUCKET/deleted"

# Geprüft wird nur, was vor dem Abgleich da war: Was währenddessen hochgeladen wird, holt erst der nächste Lauf.
# Fünf Minuten Abstand gleichen Uhren aus, die nicht ganz gleich gehen.
before=$(date -u -d "@$(($(date +%s) - 300))" +%Y-%m-%dT%H:%M:%S)
# Die Größe genügt zum Vergleich: Ein Objekt, das es gibt, ändert sich nicht mehr.
rclone sync "files:$FILES_BUCKET" "$current" --size-only --backup-dir "$deleted/$today" --stats-one-line --stats 1m
rclone check "files:$FILES_BUCKET" "$current" --size-only --one-way --min-age "$before"

for dir in $(rclone lsf --dirs-only "$deleted"); do
  day=${dir%/}
  if [ "$day" \< "$cutoff" ]; then
    rclone purge "$deleted/$day"
  fi
done
echo "Dateien gesichert; gelöschte vor $cutoff entfernt."
