#!/bin/sh
# Runs the script that syncs the files into the backup storage (.infra/files/backup-files.sh, docs/specification.md 7.4)
# against directories in place of the two S3 storages, and once against an S3 server to count its requests. In the
# chart's rclone image, whose shell and tools the script gets in the cluster too (task chart:files). Every case has
# directories of its own. Usage: backup-files-test.sh <backup-files.sh>
set -eu

script=$1
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
now=$(date +%s)
day() { date -u -d "@$((now - $1 * 86400))" +%F; }

fail() {
  echo "FAIL: $name: $1" >&2
  tail -n 30 "$dir/log" | sed 's/^/    /' >&2
  exit 1
}

file() {
  mkdir -p "$(dirname "$dir/$1")"
  echo "${2:-$1}" >"$dir/$1"
}
# The files of an installation, synced once.
synced() {
  for number in $(seq 1 20); do file "files/nacho/spaces/a/$number"; done
  passes
}

# The script as in the CronJob, with directories as remotes; further variables as arguments.
run() {
  env RCLONE_CONFIG_FILES_TYPE=alias RCLONE_CONFIG_FILES_REMOTE="$dir/files" RCLONE_CONFIG_BACKUP_TYPE=alias \
    RCLONE_CONFIG_BACKUP_REMOTE="$dir/backup" FILES_BUCKET=nacho BACKUP_BUCKET=nacho-files RETENTION_DAYS=30 "$@" \
    sh "$script" >"$dir/log" 2>&1
}
passes() { run "$@" || fail "the run failed"; }
fails() { if run "$@"; then fail "the run passed"; fi; }
says() { grep -q -F -e "$1" "$dir/log" || fail "the log does not say '$1'"; }
has() { [ -f "$dir/backup/nacho-files/$1" ] || fail "the backup lacks $1"; }
lacks() { [ ! -e "$dir/backup/nacho-files/$1" ] || fail "the backup still has $1"; }

# Something happens right after the sync: after_sync <command> runs the script with an rclone that does it.
after_sync() {
  mkdir -p "$dir/bin"
  cat >"$dir/bin/rclone" <<EOF
#!/bin/sh
$(command -v rclone) "\$@" || exit
if [ "\$1" = sync ]; then $1; fi
EOF
  chmod +x "$dir/bin/rclone"
}

# --- What passes ---

files_arrive_and_deleted_ones_move() {
  synced
  has current/spaces/a/20
  file files/nacho/spaces/b/1
  rm "$dir/files/nacho/spaces/a/7"
  passes
  has current/spaces/b/1
  lacks current/spaces/a/7
  has "deleted/$(day 0)/spaces/a/7"
}
an_upload_during_the_run_waits_for_the_next() {
  synced
  after_sync "echo new >'$dir/files/nacho/spaces/a/during'"
  passes PATH="$dir/bin:$PATH"
  lacks current/spaces/a/during
  passes
  has current/spaces/a/during
}
a_deletion_during_the_run_waits_for_the_next() {
  synced
  after_sync "rm -f '$dir/files/nacho/spaces/a/7'"
  passes PATH="$dir/bin:$PATH"
  has current/spaces/a/7
  passes
  has "deleted/$(day 0)/spaces/a/7"
}
only_expired_days_go() {
  synced
  for ago in 0 29 30 31 45; do file "backup/nacho-files/deleted/$(day $ago)/spaces/b/1"; done
  passes
  for ago in 0 29 30; do has "deleted/$(day $ago)/spaces/b/1"; done
  for ago in 31 45; do lacks "deleted/$(day $ago)"; done
}
# An empty file storage is no error here: whatever the backup had is in deleted/<day> then.
an_empty_file_storage() {
  synced
  rm -r "$dir/files/nacho"
  mkdir "$dir/files/nacho"
  passes
  has "deleted/$(day 0)/spaces/a/20"
}
# They are deleted for good at the source, so a copy would be all that is left of them. A folder of that name in a Space
# is none of them.
exports_of_a_workspace_stay_out() {
  file files/nacho/imports/a/export
  file files/nacho/spaces/a/imports/1
  synced
  has current/spaces/a/imports/1
  lacks current/imports
  passes
  lacks current/imports
}
names_a_list_could_misread() {
  for odd in '# a' '; b' ' c' 'd ' 'e*[f]{g}' 'ä ö'; do file "files/nacho/web/$odd"; done
  passes
  for odd in '# a' '; b' ' c' 'd ' 'e*[f]{g}' 'ä ö'; do has "current/web/$odd"; done
  # A list whose lines are trimmed would look for "d" here, find it nowhere and miss that "d " is gone.
  after_sync "rm '$dir/backup/nacho-files/current/web/d '"
  fails PATH="$dir/bin:$PATH"
}

# --- What fails ---

# Files just uploaded count as well, as long as they were there before the sync.
a_file_that_did_not_arrive() {
  synced
  file "backup/nacho-files/deleted/$(day 31)/spaces/b/1"
  file files/nacho/spaces/a/new
  after_sync "rm '$dir/backup/nacho-files/current/spaces/a/new'"
  fails PATH="$dir/bin:$PATH"
  says "spaces/a/new"
  # Nothing expires in a run that failed.
  has "deleted/$(day 31)/spaces/b/1"
}
a_file_that_arrived_with_another_size() {
  synced
  after_sync "echo cut off >'$dir/backup/nacho-files/current/spaces/a/7'"
  fails PATH="$dir/bin:$PATH"
  says "spaces/a/7"
}
a_file_storage_that_cannot_be_listed() {
  synced
  rm -r "$dir/files"
  fails
  has current/spaces/a/20
}

# --- What it costs ---

# Listings only: an unchanged object must not cost a request of its own, neither here nor there.
an_unchanged_run_asks_for_no_single_object() {
  mkdir -p "$dir/files/nacho" "$dir/backup/nacho-files"
  serve files 9001
  serve backup 9002
  for number in $(seq 1 200); do file "files/nacho/spaces/a/$number"; done
  passes_s3
  has current/spaces/a/200
  passes_s3 RCLONE_DUMP=headers RCLONE_LOG_LEVEL=DEBUG
  sed -n 's/.*DEBUG : \([A-Z]* \/[^ ]*\) HTTP\/1\.1.*/\1/p' "$dir/log" >"$dir/requests"
  grep -q '^GET /nacho' "$dir/requests" || fail "no listing in the log of the requests"
  if grep -q 'spaces/a/[0-9]' "$dir/requests"; then
    fail "$(grep -c 'spaces/a/[0-9]' "$dir/requests") requests for single objects, although nothing changed"
  fi
}
serve() {
  rclone serve s3 "$dir/$1" --addr "127.0.0.1:$2" --auth-key key,secretsecret >"$dir/serve-$1" 2>&1 &
  for _ in $(seq 1 50); do
    if nc -z 127.0.0.1 "$2" 2>/dev/null; then return; fi
    sleep 0.1
  done
  fail "the S3 server for $1 does not answer"
}
passes_s3() {
  for remote in FILES:9001 BACKUP:9002; do
    set -- "$@" "RCLONE_CONFIG_${remote%:*}_TYPE=s3" "RCLONE_CONFIG_${remote%:*}_PROVIDER=Other" \
      "RCLONE_CONFIG_${remote%:*}_ENDPOINT=http://127.0.0.1:${remote#*:}" \
      "RCLONE_CONFIG_${remote%:*}_ACCESS_KEY_ID=key" "RCLONE_CONFIG_${remote%:*}_SECRET_ACCESS_KEY=secretsecret" \
      "RCLONE_CONFIG_${remote%:*}_FORCE_PATH_STYLE=true"
  done
  passes "$@"
}

count=0
for name in files_arrive_and_deleted_ones_move an_upload_during_the_run_waits_for_the_next \
  a_deletion_during_the_run_waits_for_the_next only_expired_days_go an_empty_file_storage \
  exports_of_a_workspace_stay_out names_a_list_could_misread \
  a_file_that_did_not_arrive a_file_that_arrived_with_another_size a_file_storage_that_cannot_be_listed \
  an_unchanged_run_asks_for_no_single_object; do
  dir="$root/$name"
  mkdir -p "$dir/files" "$dir/backup"
  "$name"
  count=$((count + 1))
done
echo "backup-files.sh: $count cases as expected."
