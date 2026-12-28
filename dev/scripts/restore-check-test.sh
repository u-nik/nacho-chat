#!/usr/bin/env bash
# Runs the script of the restore check (.infra/files/restore-check.sh, docs/specification.md 7.4) with a psql and a
# kubectl that answer as the cluster would (task chart:restore-check). Usage: restore-check-test.sh <restore-check.sh>
set -euo pipefail

script=$1
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mark="2026-12-28 10:38:17.822177+00"

mkdir "$root/bin"
printf '#!/bin/sh\nexit 0\n' >"$root/bin/kubectl"
# The copy refuses the first connections, as many as STATE says, with the exit status and the words of psql. The origin
# always has the mark.
cat >"$root/bin/psql" <<'STUB'
#!/usr/bin/env bash
sql=${!#}
found=1
if [[ " $* " == *" -h copy-rw "* ]]; then
  found=$FOUND
  refused=$(cat "$STATE")
  if [ "$refused" -gt 0 ]; then
    echo $((refused - 1)) >"$STATE"
    echo 'psql: error: connection to server at "copy-rw", port 5432 failed: Connection refused' >&2
    exit 2
  fi
fi
case "$sql" in
  "select 1") echo 1 ;;
  *"returning at") echo "$MARK" ;;
  *pg_walfile_name*) echo 000000010000000000000005 ;;
  *last_archived_wal*) echo t ;;
  *"max(version_id)"*) echo 100 ;;
  *"count(*)"*) echo "$found" ;;
  *) echo "unexpected query: $sql" >&2; exit 1 ;;
esac
STUB
chmod +x "$root/bin/kubectl" "$root/bin/psql"

# check <case> <refused connections> <marks in the copy> <exit status> <what the log says>
check() {
  local status=0
  echo "$2" >"$root/state"
  env PATH="$root/bin:$PATH" STATE="$root/state" MARK="$mark" FOUND="$3" ORIGIN_HOST=origin COPY=copy MAX_SECONDS=60 ANSWER_SECONDS=3 \
    MIGRATE_USER=migrate MIGRATE_PASSWORD=unused bash "$script" >"$root/log" 2>&1 || status=$?
  if [ "$status" != "$4" ] || ! grep -q -F -e "$5" "$root/log"; then
    echo "FAIL: $1: status $status instead of $4, or the log does not say '$5'" >&2
    sed 's/^/    /' "$root/log" >&2
    exit 1
  fi
}

check "the Service of the copy leads nowhere at first" 1 1 0 "restored and checked"
check "the copy lacks the mark" 0 0 1 "the copy lacks the mark $mark"
check "the copy never answers" 1000 1 1 "the copy is ready but does not answer: psql: error: connection"
echo "restore-check.sh: 3 cases as expected."
