#!/bin/sh
# Runs the script of the copy outside the cluster (.infra/files/backup-offsite.sh, docs/specification.md 7.4) against
# directories in place of the two S3 storages: what passes, what the guard refuses, and what the target holds
# afterwards. In the chart's rclone image, whose shell and tools the script gets in the cluster too
# (task chart:offsite). Every case has directories of its own; they run side by side.
# Usage: backup-offsite-test.sh <backup-offsite.sh>
set -eu

script=$1
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
now=$(date +%s)
day() { date -u -d "@$((now - $1 * 86400))" +%F; }

fail() {
  echo "FAIL: $name: $1" >&2
  sed 's/^/    /' "$dir/log" >&2
  exit 1
}

# An object of the backup storage, an hour old: the script only checks what was there before it began.
object() {
  mkdir -p "$(dirname "$dir/backup/$1")"
  echo "${2:-$1}" >"$dir/backup/$1"
  touch -d "@$((now - 3600))" "$dir/backup/$1"
}
# A day of the database, that many days ago: a full backup and eight segments of WAL, ten objects.
database_day() {
  stamp=$(date -u -d "@$((now - $1 * 86400))" +%Y%m%d)
  object "nacho-db/nacho-postgres/base/${stamp}T020000/backup.info" "status=DONE"
  object "nacho-db/nacho-postgres/base/${stamp}T020000/data.tar.gz"
  for segment in 1 2 3 4 5 6 7 8; do object "nacho-db/nacho-postgres/wals/$stamp/$segment.gz"; done
}
no_database_day() {
  stamp=$(date -u -d "@$((now - $1 * 86400))" +%Y%m%d)
  rm -r "$dir/backup/nacho-db/nacho-postgres/base/${stamp}T020000" "$dir/backup/nacho-db/nacho-postgres/wals/$stamp"
}
# An installation with that many days of the database and 100 files, copied once: copied <days> [variables].
copied() {
  ago=$1
  shift
  mkdir -p "$dir/backup/nacho-db"
  while [ "$ago" -gt 0 ]; do
    ago=$((ago - 1))
    database_day "$ago"
  done
  number=100
  while [ "$number" -gt 0 ]; do
    object "nacho-files/current/spaces/a/$number"
    number=$((number - 1))
  done
  passes "$@"
}

# The script as in the CronJob, with directories as remotes; further variables as arguments.
run() {
  env RCLONE_CONFIG_BACKUP_TYPE=alias RCLONE_CONFIG_BACKUP_REMOTE="$dir/backup" RCLONE_CONFIG_OFFSITE_TYPE=crypt \
    RCLONE_CONFIG_OFFSITE_REMOTE="$dir/offsite" CRYPT_PASSWORD=test CRYPT_SALT=salt BUCKETS="nacho-db nacho-files" \
    DATABASE_BUCKET=nacho-db RETENTION_DAYS=30 MAX_DELETE_PERCENT=20 "$@" sh "$script" >"$dir/log" 2>&1
}
passes() { run "$@" || fail "the run failed"; }
# The guard refuses in exactly these buckets: refuses "<buckets>" [variables].
refuses() {
  want=$1
  shift
  if run "$@"; then fail "the run passed, the guard should refuse in $want"; fi
  got=$(sed -n 's/^REFUSED: \([^:]*\): .*/\1/p' "$dir/log" | tr '\n' ' ')
  [ "$got" = "$want " ] || fail "refused in '$got', want '$want'"
}
says() { grep -q -F -e "$1" "$dir/log" || fail "the log does not say '$1'"; }

# What the target holds, decrypted.
at_target() {
  RCLONE_CONFIG_OFFSITE_TYPE=crypt RCLONE_CONFIG_OFFSITE_REMOTE="$dir/offsite" \
    RCLONE_CONFIG_OFFSITE_PASSWORD=$(rclone obscure test) RCLONE_CONFIG_OFFSITE_PASSWORD2=$(rclone obscure salt) \
    rclone lsf --recursive --files-only offsite: 2>/dev/null
}
holds() { at_target | grep -q -x -F -e "$1" || fail "the target lacks $1"; }
mirrors() {
  at_target | sort >"$dir/at-target"
  (cd "$dir/backup" && find . -type f | sed 's|^\./||' | sort) >"$dir/at-source"
  cmp -s "$dir/at-source" "$dir/at-target" || fail "the target is not what the backup storage holds"
}
# Every object of the target with its checksum; untouched: all of them are still there afterwards.
remember() { find "$dir/offsite" -type f -exec sha256sum {} + | sort >"$dir/before"; }
untouched() {
  [ -s "$dir/before" ] || fail "nothing was at the target before"
  find "$dir/offsite" -type f -exec sha256sum {} + | sort >"$dir/after"
  [ -z "$(comm -23 "$dir/before" "$dir/after")" ] || fail "the target lost or changed objects"
}

# --- What passes ---

first_run_of_a_new_installation() {
  database_day 0
  mkdir -p "$dir/backup/nacho-files"
  passes
  mirrors
  if find "$dir/offsite" | grep -q -e nacho-postgres -e current; then fail "names are readable at the target"; fi
}
nothing_gone_deletes_nothing() {
  copied 3
  remember
  passes
  untouched
  mirrors
}
ordinary_expiry_of_the_database() {
  copied 31
  no_database_day 30
  object nacho-db/nacho-postgres/wals/new.gz
  passes
  mirrors
}
# Six days of 31 are 19 percent, seven are 23.
expiry_after_days_without_a_run() {
  copied 31
  for ago in 25 26 27 28 29 30; do no_database_day $ago; done
  passes
  mirrors
}
# A share of exactly 20 percent passes, one object more does not (a_mass_deletion_of_files).
the_share_itself_passes() {
  copied 1
  for number in $(seq 1 20); do rm "$dir/backup/nacho-files/current/spaces/a/$number"; done
  passes
  mirrors
}
# What backup-files.sh moves is still there, so a deleted Space or a whole period of the client's files passes.
files_moved_to_deleted() {
  copied 1
  mkdir -p "$dir/backup/nacho-files/deleted/$(day 0)/spaces"
  mv "$dir/backup/nacho-files/current/spaces/a" "$dir/backup/nacho-files/deleted/$(day 0)/spaces/a"
  passes
  mirrors
}
files_expired_in_deleted() {
  for number in $(seq 1 50); do object "nacho-files/deleted/$(day 31)/spaces/b/$number"; done
  copied 1
  rm -r "$dir/backup/nacho-files/deleted"
  passes
  mirrors
}
a_large_deletion_let_pass_once() {
  copied 10
  for ago in 2 3 4 5 6 7 8 9; do no_database_day $ago; done
  refuses nacho-db
  passes MAX_DELETE_PERCENT=100
  mirrors
  passes
}
# Without the chart's PostgreSQL, nothing writes into the bucket of the database.
an_external_postgresql() {
  mkdir -p "$dir/backup/nacho-db"
  object nacho-files/current/spaces/a/1
  passes DATABASE_BUCKET=
  mirrors
}

# --- What the guard refuses ---

an_emptied_source() {
  copied 3
  remember
  rm -r "$dir/backup"
  mkdir -p "$dir/backup/nacho-db" "$dir/backup/nacho-files"
  refuses "nacho-db nacho-files"
  untouched
  says "no completed full backup"
  says "100 of 100 objects in current/spaces"
  says "MAX_DELETE_PERCENT=100"
  # A let-through run does not replace the missing full backup.
  refuses nacho-db MAX_DELETE_PERCENT=100
}
# The storage came back empty, and PostgreSQL goes on writing to it: first WAL, at night a full backup.
a_source_that_fills_again() {
  copied 3
  remember
  rm -r "$dir/backup/nacho-db"
  object nacho-db/nacho-postgres/wals/new.gz
  refuses nacho-db
  untouched
  holds nacho-db/nacho-postgres/wals/new.gz
  object nacho-db/nacho-postgres/base/20991231T020000/backup.info "status=DONE"
  refuses nacho-db
  says "6 of 6 objects in nacho-postgres/base"
  says "24 of 25 objects in nacho-postgres/wals"
  untouched
  holds nacho-db/nacho-postgres/base/20991231T020000/backup.info
  # Filled from the copy again (docs/operations.md), the next run passes.
  for ago in 0 1 2; do database_day $ago; done
  passes
  mirrors
}
a_full_backup_that_failed() {
  copied 1
  remember
  rm -r "$dir/backup/nacho-db/nacho-postgres/base"
  object nacho-db/nacho-postgres/base/20991231T020000/backup.info "status=FAILED"
  refuses nacho-db
  says "no completed full backup"
  untouched
}
expiry_after_more_days_without_a_run() {
  copied 31
  remember
  for ago in 24 25 26 27 28 29 30; do no_database_day $ago; done
  refuses nacho-db
  untouched
}
# One bucket refused keeps the other from deleting too, and what is new arrives in both.
a_mass_deletion_of_files() {
  copied 4
  for number in $(seq 1 21); do rm "$dir/backup/nacho-files/current/spaces/a/$number"; done
  object nacho-files/current/spaces/a/new
  object nacho-db/nacho-postgres/wals/new.gz
  rm "$dir/backup/nacho-db/nacho-postgres/wals/$(date -u -d "@$((now - 3 * 86400))" +%Y%m%d)/1.gz"
  refuses nacho-files
  says "21 of 100 objects in current/spaces"
  holds nacho-files/current/spaces/a/1
  holds nacho-files/current/spaces/a/new
  holds nacho-db/nacho-postgres/wals/new.gz
  holds "nacho-db/nacho-postgres/wals/$(date -u -d "@$((now - 3 * 86400))" +%Y%m%d)/1.gz"
}
# After a loss, the sync of the files fills current/ again within the hour, but not deleted/: the few files missing
# there are all of their kind.
the_night_after_a_loss() {
  for number in $(seq 1 20); do object "nacho-files/deleted/$(day 5)/spaces/b/$number"; done
  copied 3
  remember
  rm -r "$dir/backup/nacho-db" "$dir/backup/nacho-files/deleted"
  object nacho-db/nacho-postgres/wals/new.gz
  refuses "nacho-db nacho-files"
  says "20 of 20 objects in deleted/$(day 5)"
  untouched
}
# Without the full backups, the WAL alone restores nothing: a day of them is two objects among the WAL's eight.
full_backups_gone_without_the_wal() {
  copied 31
  remember
  for ago in $(seq 1 30); do
    rm -r "$dir/backup/nacho-db/nacho-postgres/base/$(date -u -d "@$((now - ago * 86400))" +%Y%m%d)T020000"
  done
  refuses nacho-db
  says "60 of 62 objects in nacho-postgres/base"
  untouched
}
# The same with an external PostgreSQL, where no full backup is missed, and next to a large day that expires anyway.
the_night_after_a_loss_with_an_expired_day() {
  for number in $(seq 1 20); do object "nacho-files/deleted/$(day 5)/spaces/b/$number"; done
  for number in $(seq 1 100); do object "nacho-files/deleted/$(day 31)/web/$number"; done
  copied 0 DATABASE_BUCKET=
  remember
  rm -r "$dir/backup/nacho-files/deleted"
  refuses nacho-files DATABASE_BUCKET=
  says "20 of 20 objects in deleted/$(day 5)"
  untouched
}
# After a restore, the database writes into a new folder next to the old one (backup.serverName).
the_live_folder_of_two_gone() {
  copied 31
  for object in base/20991231T020000/backup.info base/20991231T020000/data.tar.gz wals/1.gz wals/2.gz; do
    object "nacho-db/nacho-postgres-2/$object"
  done
  passes
  remember
  rm -r "$dir/backup/nacho-db/nacho-postgres-2"
  refuses nacho-db
  says "2 of 2 objects in nacho-postgres-2/base"
  untouched
}
# After a restore of the file storage, every file is in current/ and in deleted/<day>. A day that goes itself saves
# nothing.
emptied_with_the_files_in_an_expired_day() {
  for number in $(seq 1 100); do object "nacho-files/deleted/$(day 31)/spaces/a/$number"; done
  copied 1
  remember
  rm -r "$dir/backup/nacho-files"
  mkdir -p "$dir/backup/nacho-files"
  refuses nacho-files
  says "100 of 100 objects in current/spaces"
  untouched
}
# The same while the expired day is still there: the next purge would take the last copy.
files_gone_before_an_expired_day_is_purged() {
  for number in $(seq 1 100); do object "nacho-files/deleted/$(day 31)/spaces/a/$number"; done
  copied 1
  remember
  rm -r "$dir/backup/nacho-files/current"
  refuses nacho-files
  says "100 of 100 objects in current/spaces"
  untouched
}
# Nor does a copy in deleted/ save a file if it is gone too, even where the day itself stays below the share.
files_gone_together_with_their_moved_copies() {
  for number in $(seq 1 100); do object "nacho-files/deleted/$(day 5)/spaces/a/$number"; done
  for number in $(seq 1 400); do object "nacho-files/deleted/$(day 5)/spaces/b/$number"; done
  copied 1
  remember
  rm -r "$dir/backup/nacho-files/current" "$dir/backup/nacho-files/deleted/$(day 5)/spaces/a"
  refuses nacho-files
  says "REFUSED: nacho-files: 100 of 100 objects in current/spaces at the target"
  untouched
}
# A file moved to deleted/<day> is no loss once it has arrived there at the target, not as soon as it was listed.
a_source_emptied_during_the_run() {
  copied 1
  remember
  mkdir -p "$dir/backup/nacho-files/deleted/$(day 0)/spaces" "$dir/bin"
  mv "$dir/backup/nacho-files/current/spaces/a" "$dir/backup/nacho-files/deleted/$(day 0)/spaces/a"
  cat >"$dir/bin/rclone" <<EOF
#!/bin/sh
if [ "\$1 \$2" = "copy backup:nacho-files" ]; then rm -r "$dir/backup/nacho-files/deleted"; fi
exec $(command -v rclone) "\$@"
EOF
  chmod +x "$dir/bin/rclone"
  refuses nacho-files PATH="$dir/bin:$PATH"
  says "100 of 100 objects in current/spaces"
  untouched
}
# deleted/<day> goes only after RETENTION_DAYS.
files_gone_from_deleted_too_early() {
  for number in $(seq 1 50); do object "nacho-files/deleted/$(day 29)/spaces/b/$number"; done
  copied 1
  remember
  rm -r "$dir/backup/nacho-files/deleted"
  refuses nacho-files
  says "50 of 50 objects in deleted/$(day 29)"
  untouched
}
# Every day counts by itself.
a_day_of_deleted_files_gone_among_many() {
  for number in $(seq 1 10); do object "nacho-files/deleted/$(day 5)/spaces/b/$number"; done
  for number in $(seq 1 90); do object "nacho-files/deleted/$(day 4)/spaces/b/$number"; done
  copied 1
  remember
  rm -r "$dir/backup/nacho-files/deleted/$(day 5)"
  refuses nacho-files
  says "10 of 10 objects in deleted/$(day 5)"
  untouched
}
# A target that cannot be read is no missing one, which counts as empty: the run ends.
a_target_that_cannot_be_read() {
  copied 1
  remember
  mkdir "$dir/bin"
  cat >"$dir/bin/rclone" <<EOF
#!/bin/sh
if [ "\$1 \$4" = "lsf offsite:nacho-files" ]; then echo "access denied" >&2; exit 1; fi
exec $(command -v rclone) "\$@"
EOF
  chmod +x "$dir/bin/rclone"
  if run PATH="$dir/bin:$PATH"; then fail "the run passed without the list of the target"; fi
  says "access denied"
  untouched
}
# A bucket that cannot be read is no empty one: the run ends before it counts anything, whatever the share.
a_missing_source() {
  copied 1
  remember
  rm -r "$dir/backup/nacho-files"
  if run MAX_DELETE_PERCENT=100; then fail "the run passed without the bucket of the files"; fi
  untouched
}

# --- Versioning of the target ---

# A directory has no versioning, so a program in front of rclone answers for it.
the_versioning_of_the_target() {
  copied 1
  says "WARNING: whether the target keeps earlier versions cannot be read"
  mkdir "$dir/bin"
  cat >"$dir/bin/rclone" <<EOF
#!/bin/sh
if [ "\$1 \$2 \$3" = "backend versioning $dir/offsite" ] && [ \$# -eq 3 ]; then echo "\\"\$VERSIONING\\""; exit; fi
exec $(command -v rclone) "\$@"
EOF
  chmod +x "$dir/bin/rclone"
  for status in Unversioned Suspended; do
    passes PATH="$dir/bin:$PATH" VERSIONING=$status
    says "WARNING: versioning is off at the target (\"$status\")"
  done
  passes PATH="$dir/bin:$PATH" VERSIONING=Enabled
  if grep -q WARNING "$dir/log"; then fail "a warning although versioning is on"; fi
}

cases=$(sed -n 's/^\([a-z_]*\)() {$/\1/p' "$0" | sed -n '/^first_run_of_a_new_installation$/,$p')
for name in $cases; do
  dir=$root/$name
  mkdir -p "$dir/backup"
  : >"$dir/log"
  # Not "$name" && …: that would switch set -e off in the case.
  (
    "$name"
    touch "$dir/passed"
  ) &
done
wait
count=0
for name in $cases; do
  [ -e "$root/$name/passed" ] || { echo "backup-offsite-test: $name failed" >&2; exit 1; }
  count=$((count + 1))
done
[ "$count" -ge 27 ] || { echo "backup-offsite-test: only $count cases ran" >&2; exit 1; }
echo "backup-offsite.sh: $count cases as expected."
