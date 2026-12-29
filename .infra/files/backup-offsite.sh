#!/bin/sh
# Copies the backups from the cluster to a target outside it, encrypted with rclone crypt
# (docs/specification.md 7.4): contents and names there are unreadable without CRYPT_PASSWORD and CRYPT_SALT.
# What expires in the cluster after RETENTION_DAYS days goes at the target as well, but an emptied source does not
# empty the target: what is new is copied first, then a guard looks at every bucket, and only if it refuses none is
# anything deleted. Otherwise the run fails (NachoBackupJobFailed).
#
# The remotes backup: and offsite: come from the environment (RCLONE_CONFIG_*), as do BUCKETS, RETENTION_DAYS,
# DATABASE_BUCKET (the one of them with the base backups; empty without the chart's PostgreSQL) and
# MAX_DELETE_PERCENT (backup.offsite.maxDeletePercent).
set -eu

# rclone expects the passwords in its own obfuscation, not in plain text.
RCLONE_CONFIG_OFFSITE_PASSWORD=$(rclone obscure "$CRYPT_PASSWORD")
RCLONE_CONFIG_OFFSITE_PASSWORD2=$(rclone obscure "$CRYPT_SALT")
export RCLONE_CONFIG_OFFSITE_PASSWORD RCLONE_CONFIG_OFFSITE_PASSWORD2

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
refused=""

# Every object of a bucket, sorted by path. Without a pipe, so that a list that fails ends the run instead of
# counting as a short one. The lists share the 1 GiB of /tmp: they are sorted in place, and two of the long ones are
# removed early.
list() {
  rclone lsf --recursive --files-only "$1" >"$2" || return
  LC_ALL=C sort -o "$2" "$2"
}
# The target may be missing until something has been copied, which rclone reports with exit code 3. The script does not
# create it: the credentials need no right to create buckets.
list_target() {
  list "offsite:$1" "$2" || [ $? -eq 3 ]
}

refuse() {
  refused="$refused $1"
  echo "REFUSED: $1: $2 New objects are copied, nothing is deleted at the target." >&2
}

# The guard knows nothing of a source that is damaged but not emptied, nor of whoever deletes at the target itself:
# against both, only the earlier versions there help (docs/specification.md 7.4).
versioning=$(rclone backend versioning "$RCLONE_CONFIG_OFFSITE_REMOTE") || versioning=""
case $versioning in
  '"Enabled"') ;;
  "") echo "WARNING: whether the target keeps earlier versions cannot be read; check that versioning is on there" \
    "(https://u-nik.github.io/nacho-chat/en/installation/backup/#a-backup-storage-in-the-cluster)" >&2 ;;
  *) echo "WARNING: versioning is off at the target ($versioning): what is overwritten or deleted there is lost" \
    "(https://u-nik.github.io/nacho-chat/en/installation/backup/#a-backup-storage-in-the-cluster)" >&2 ;;
esac

for bucket in $BUCKETS; do
  # Only what was there before the copy is checked: the WAL grows around the clock, and what arrives during the
  # copy is picked up by the next run. A margin of five minutes evens out clocks that are not quite in step.
  before=$(date -u -d "@$(($(date +%s) - 300))" +%Y-%m-%dT%H:%M:%S)
  # What may go is decided by what was there before the copy, the target first: whatever it holds by then, the source
  # has had before, so an object that arrives in between never looks gone.
  list_target "$bucket" "$work/target"
  list "backup:$bucket" "$work/source"
  # As in backup-files.sh, which removes what is older. After the list, so that a run over midnight is not behind it.
  cutoff=$(date -u -d "@$(($(date +%s) - RETENTION_DAYS * 86400))" +%F)

  # WAL, full backups and files do not change anymore once they exist.
  rclone copy "backup:$bucket" "offsite:$bucket" --size-only --stats-one-line --stats 1m
  # With encryption there is no common checksum; rclone reports this as an ERROR and compares by size.
  # The exit code says whether something is missing or differs.
  rclone check "backup:$bucket" "offsite:$bucket" --size-only --one-way --min-age "$before"

  # A store that came back empty has WAL again within minutes, but no base backup until the next night.
  if [ "$bucket" = "$DATABASE_BUCKET" ]; then
    rclone cat "backup:$bucket" --include '/*/base/*/backup.info' >"$work/backups"
    if ! grep -q '^status=DONE$' "$work/backups"; then
      refuse "$bucket" "the backup storage holds no completed full backup of the database. Was it lost or emptied?\
 Check it, then make a full backup; until there is one, every run fails (https://u-nik.github.io/nacho-chat/en/installation/backup/#the-copy-is-refused)."
      continue
    fi
  fi

  LC_ALL=C comm -13 "$work/source" "$work/target" >"$work/gone-$bucket"
  rm "$work/source"
  # In the bucket of the files, two kinds of these are no loss, however many they are (a deleted Space, the client's
  # files of a whole period): the days in deleted/ that are older than RETENTION_DAYS, and what backup-files.sh moved
  # from current/ to deleted/<day>, as soon as it has arrived there at the target too. It has to stay there: neither
  # may it be gone itself, nor may the day have expired, for then the next purge takes the last copy.
  list_target "$bucket" "$work/copied"
  LC_ALL=C comm -23 "$work/copied" "$work/gone-$bucket" >"$work/staying"
  rm "$work/copied"
  awk -F / -v cutoff="$cutoff" '
    $1 == "deleted" && $2 >= cutoff { sub("^deleted/[^/]*", "current"); print }' "$work/staying" >"$work/moved"
  LC_ALL=C sort -u -o "$work/moved" "$work/moved"
  LC_ALL=C comm -23 "$work/gone-$bucket" "$work/moved" >"$work/unmoved"
  # The share applies to every folder by itself: full backups (<server>/base), WAL (<server>/wals), files
  # (current/<kind>) and the deleted files of a day (deleted/<day>). The few objects of one would otherwise go unnoticed
  # among the many of another.
  lost=$(awk -F / -v cutoff="$cutoff" -v percent="$MAX_DELETE_PERCENT" '
    $1 == "deleted" && $2 < cutoff { next }
    { folder = $1 "/" $2 }
    FILENAME == ARGV[1] { total[folder]++; next }
    { lost[folder]++ }
    END {
      for (folder in lost) if (lost[folder] * 100 > total[folder] * percent) {
        printf "%s%d of %d objects in %s", separator, lost[folder], total[folder], folder
        separator = ", "
      }
    }' "$work/target" "$work/unmoved")
  if [ -n "$lost" ]; then
    refuse "$bucket" "$lost at the target are gone from the backup storage, more than $MAX_DELETE_PERCENT percent. Was\
 it lost or emptied? Check it; if the deletion is on purpose, let it pass with one run with MAX_DELETE_PERCENT=100\
 (https://u-nik.github.io/nacho-chat/en/installation/backup/#the-copy-is-refused)."
  fi
done

# Both buckets are in one storage, so one refusal holds for both.
if [ -n "$refused" ]; then
  echo "Backups copied offsite, but nothing deleted there; the guard refused:$refused" >&2
  exit 1
fi
for bucket in $BUCKETS; do
  # By the list and not with rclone sync: what goes is exactly what was counted, even if the source has been emptied
  # since.
  if [ -s "$work/gone-$bucket" ]; then
    rclone delete "offsite:$bucket" --files-from-raw "$work/gone-$bucket"
  fi
done
echo "Backups synced offsite: $BUCKETS"
