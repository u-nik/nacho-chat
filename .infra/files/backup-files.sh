#!/bin/sh
# Syncs the files into the backup storage (docs/specification.md 7.4). Objects are never overwritten: what
# is new goes to current/; what the file storage no longer has moves to deleted/<day> and stays there for
# RETENTION_DAYS days. The remotes files: and backup: come from the environment (RCLONE_CONFIG_*), as do
# FILES_BUCKET, BACKUP_BUCKET and RETENTION_DAYS.
set -eu

today=$(date -u +%F)
cutoff=$(date -u -d "@$(($(date +%s) - RETENTION_DAYS * 86400))" +%F)
current="backup:$BACKUP_BUCKET/current"
deleted="backup:$BACKUP_BUCKET/deleted"

# Only what was there before the sync is checked: what is uploaded in the meantime is picked up by the next run.
# A margin of five minutes evens out clocks that are not quite in step.
before=$(date -u -d "@$(($(date +%s) - 300))" +%Y-%m-%dT%H:%M:%S)
# The size is enough for the comparison: an object that exists does not change anymore.
rclone sync "files:$FILES_BUCKET" "$current" --size-only --backup-dir "$deleted/$today" --stats-one-line --stats 1m
rclone check "files:$FILES_BUCKET" "$current" --size-only --one-way --min-age "$before"

for dir in $(rclone lsf --dirs-only "$deleted"); do
  day=${dir%/}
  if [ "$day" \< "$cutoff" ]; then
    rclone purge "$deleted/$day"
  fi
done
echo "Files backed up; deleted ones from before $cutoff removed."
