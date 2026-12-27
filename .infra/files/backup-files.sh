#!/bin/sh
# Syncs the files into the backup storage (docs/specification.md 7.4). Objects are never overwritten: what
# is new goes to current/; what the file storage no longer has moves to deleted/<day> and stays there for
# RETENTION_DAYS days. The remotes files: and backup: come from the environment (RCLONE_CONFIG_*), as do
# FILES_BUCKET, BACKUP_BUCKET and RETENTION_DAYS.
set -eu

today=$(date -u +%F)
cutoff=$(date -u -d "@$(($(date +%s) - RETENTION_DAYS * 86400))" +%F)
# The exports of Slack workspaces are gone from the file storage as soon as they are read, and must be gone everywhere
# then (docs/specification.md 5.10): the backup never gets them.
passing="/imports/**"
current="backup:$BACKUP_BUCKET/current"
deleted="backup:$BACKUP_BUCKET/deleted"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Only what was there before the sync is checked: what is uploaded in the meantime is picked up by the next run. The
# names say which that is, not --min-age: S3 does not list the time rclone means, and it would ask both storages for
# that of every object, one request each and one after the other within a Space. Without ListR, rclone lists several
# Spaces at a time, as in the sync; one listing of the whole bucket takes several times as long.
rclone lsf --recursive --files-only --disable ListR --exclude "$passing" "files:$FILES_BUCKET" >"$work/files"
# The size is enough for the comparison: an object that exists does not change anymore.
rclone sync "files:$FILES_BUCKET" "$current" --exclude "$passing" --size-only --backup-dir "$deleted/$today" --stats-one-line --stats 1m
rclone check "files:$FILES_BUCKET" "$current" --size-only --one-way --files-from-raw "$work/files"

for dir in $(rclone lsf --dirs-only "$deleted"); do
  day=${dir%/}
  if [ "$day" \< "$cutoff" ]; then
    rclone purge "$deleted/$day"
  fi
done
echo "Files backed up; deleted ones from before $cutoff removed."
