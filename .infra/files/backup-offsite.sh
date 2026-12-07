#!/bin/sh
# Copies the backups from the cluster to a target outside it, encrypted with rclone crypt
# (docs/specification.md 7.4): contents and names there are unreadable without CRYPT_PASSWORD and CRYPT_SALT.
# The target is a mirror: what goes in the cluster after RETENTION_DAYS days goes there as well. The remotes
# backup: and offsite: come from the environment (RCLONE_CONFIG_*), as does BUCKETS.
set -eu

# rclone expects the passwords in its own obfuscation, not in plain text.
RCLONE_CONFIG_OFFSITE_PASSWORD=$(rclone obscure "$CRYPT_PASSWORD")
RCLONE_CONFIG_OFFSITE_PASSWORD2=$(rclone obscure "$CRYPT_SALT")
export RCLONE_CONFIG_OFFSITE_PASSWORD RCLONE_CONFIG_OFFSITE_PASSWORD2

for bucket in $BUCKETS; do
  # Only what was there before the sync is checked: the WAL grows around the clock, and what arrives during the
  # sync is picked up by the next run. A margin of five minutes evens out clocks that are not quite in step.
  before=$(date -u -d "@$(($(date +%s) - 300))" +%Y-%m-%dT%H:%M:%S)
  # WAL, full backups and files do not change anymore once they exist.
  rclone sync "backup:$bucket" "offsite:$bucket" --size-only --stats-one-line --stats 1m
  # With encryption there is no common checksum; rclone reports this as an ERROR and compares by size.
  # The exit code says whether something is missing or differs.
  rclone check "backup:$bucket" "offsite:$bucket" --size-only --one-way --min-age "$before"
done
echo "Backups synced offsite: $BUCKETS"
