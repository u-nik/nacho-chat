#!/usr/bin/env bash
# Rehearses the backup in the local cluster (docs/specification.md 7.4): sync of the files, copy to
# "offsite" and a restore of the database from the backup, each as a job from the chart's
# CronJob. With "offsite" at the end, instead the way back from the copy outside the cluster, as in docs/operations.md
# ("The cluster is lost"): the copy goes to a second object storage, and from that alone come a database in a namespace
# of its own and the files. With "backup" at the end, only the full backup and the sync of the files, and with "check"
# only the restore of the database from the backup that is there: reinstall.sh uninstalls the chart between the two.
# Usage: restore.sh <kubeconfig> <context> <namespace> [offsite|backup|check]
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

kubeconfig=$1
context=$2
namespace=$3
rehearsal=${4:-}
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context" --namespace "$namespace")
run=$(date +%s)

# Waits at most $1 seconds until kubectl get with the remaining arguments reports one of the states $2 or $3,
# and prints it: a job has often already failed after a few seconds.
until_one_of() {
  local seconds=$1 done=$2 failed=$3 state=""
  shift 3
  for ((waited = 0; waited < seconds; waited += 5)); do
    state=$("${kubectl[@]}" get "$@" 2>/dev/null || true)
    case " $state " in
      *" $done "*) echo "$done"; return ;;
      *" $failed "*) echo "$failed"; return ;;
    esac
    sleep 5
  done
  echo "timed out"
}

# A job from the CronJob, until it is done; if it fails, its logs are shown. Further arguments are variables that
# differ from the CronJob's.
job() {
  local cronjob=$1 seconds=$2 name
  shift 2
  name="$cronjob-test-$run"
  "${kubectl[@]}" create job "$name" --from="cronjob/$cronjob" --dry-run=client -o yaml |
    if [ $# -gt 0 ]; then kubectl set env --local --filename - "$@" -o yaml; else cat; fi |
    "${kubectl[@]}" apply --filename - >/dev/null
  finish "$name" "$seconds"
}
finish() {
  local name=$1 seconds=$2
  echo "== $name"
  if [ "$(until_one_of "$seconds" Complete Failed "job/$name" -o 'jsonpath={.status.conditions[?(@.status=="True")].type}')" != Complete ]; then
    "${kubectl[@]}" logs "job/$name" --all-containers --tail=50 >&2 || true
    echo "$name did not complete" >&2
    exit 1
  fi
  "${kubectl[@]}" logs "job/$name" --tail=5
  "${kubectl[@]}" delete job "$name" --wait=false >/dev/null
}

if [ "$rehearsal" != check ]; then
  # A full backup now, as the chart makes one every night: without it, nothing can be restored.
  backup="nacho-postgres-test-$run"
  echo "== $backup"
  "${kubectl[@]}" apply -f - >/dev/null <<EOF
apiVersion: postgresql.cnpg.io/v1
kind: Backup
metadata:
  name: $backup
spec:
  cluster: { name: nacho-postgres }
  method: plugin
  pluginConfiguration: { name: barman-cloud.cloudnative-pg.io }
EOF
  if [ "$(until_one_of 600 completed failed "backup/$backup" -o 'jsonpath={.status.phase}')" != completed ]; then
    "${kubectl[@]}" get "backup/$backup" -o jsonpath='{.status.phase}: {.status.error}{"\n"}' >&2
    exit 1
  fi

  job nacho-backup-files 600
fi
if [ "$rehearsal" = backup ]; then exit 0; fi

if [ "$rehearsal" = offsite ]; then
  outside=offsite-rehearsal
  other=(kubectl --kubeconfig "$kubeconfig" --context "$context" --namespace "$outside")
  work=$(mktemp -d)
  # The namespace holds everything this rehearsal creates, the second object storage and the database.
  cleanup() {
    rm -rf "$work"
    kubectl --kubeconfig "$kubeconfig" --context "$context" delete namespace "$outside" --ignore-not-found --wait \
      --timeout=5m >/dev/null
  }
  trap cleanup EXIT
  cleanup
  mkdir -p "$work/keys"
  "${kubectl[@]}" create namespace "$outside" >/dev/null

  # The second object storage: the one of dev/install/stores.yaml for backups, with the keys of the offsite target,
  # through files and never through a command line.
  for key in accessKey secretKey; do
    "${kubectl[@]}" get secret nacho-backup-offsite -o "jsonpath={.data.$key}" | base64 --decode >"$work/keys/$key"
  done
  "${other[@]}" create secret generic backup-store --from-file "$work/keys" >/dev/null
  "${other[@]}" apply --filename dev/install/stores.yaml --selector app.kubernetes.io/name=backup-store >/dev/null
  "${other[@]}" rollout status deployment/backup-store --timeout 5m
  endpoint="http://backup-store.$outside.svc:9000"

  # A mark after the full backup: only the WAL of the copy carries it.
  origin=$("${kubectl[@]}" get pod --selector cnpg.io/cluster=nacho-postgres,cnpg.io/instanceRole=primary -o name)
  origin() { "${kubectl[@]}" exec "$origin" --container postgres -- psql -X -q -tA -v ON_ERROR_STOP=1 nacho -c "$1"; }
  # As the owner of the restore check's schema, which creates the same table.
  mark=$(origin "set role nacho_migrate; set client_min_messages = warning;
    create schema if not exists nacho_restore_check;
    create table if not exists nacho_restore_check.marks (at timestamptz primary key);
    insert into nacho_restore_check.marks values (clock_timestamp()) returning at")
  version=$(origin "select max(version_id) from goose_db_version")
  segment=$(origin "select pg_walfile_name(pg_switch_wal())")
  archived="select coalesce(last_archived_wal ~ '^[0-9A-F]{24}\$' and last_archived_wal >= '$segment', false)
    from pg_stat_archiver"
  for ((waited = 0; waited < 120; waited += 2)); do
    [ "$(origin "$archived")" = t ] && break
    sleep 2
  done
  [ "$waited" -lt 120 ] || { echo "the WAL $segment is not archived after two minutes" >&2; exit 1; }

  job nacho-backup-offsite 600 RCLONE_CONFIG_OFFSITES3_ENDPOINT="$endpoint"

  # Fetch the copy, decrypted, into buckets the new database reaches; the files must be those of the backup.
  fetch="nacho-offsite-fetch-$run"
  "${kubectl[@]}" create job "$fetch" --from=cronjob/nacho-backup-offsite --dry-run=client -o yaml |
    kubectl set env --local --filename - RCLONE_CONFIG_OFFSITES3_ENDPOINT="$endpoint" -o yaml |
    kubectl patch --local --filename - --type json -o yaml --patch-file /dev/fd/3 3<<'EOF' |
- op: replace
  path: /spec/template/spec/containers/0/command
  value:
    - sh
    - -euc
    - |
      export RCLONE_CONFIG_OFFSITE_PASSWORD=$(rclone obscure "$CRYPT_PASSWORD")
      export RCLONE_CONFIG_OFFSITE_PASSWORD2=$(rclone obscure "$CRYPT_SALT")
      rclone copy offsite:nacho-db offsites3:nacho-db
      rclone copy offsite:nacho-files offsites3:nacho-files
      rclone check backup:nacho-files offsites3:nacho-files --download
EOF
    "${kubectl[@]}" apply --filename - >/dev/null
  finish "$fetch" 600

  # The database from the fetched copy, with the definition the restore check uses.
  "${other[@]}" apply --filename - >/dev/null <<EOF
apiVersion: barmancloud.cnpg.io/v1
kind: ObjectStore
metadata:
  name: nacho-backup
spec:
  configuration:
    destinationPath: s3://nacho-db/
    endpointURL: $endpoint
    s3Credentials:
      accessKeyId: { name: backup-store, key: accessKey }
      secretAccessKey: { name: backup-store, key: secretKey }
    wal: { compression: gzip }
    data: { compression: gzip }
EOF
  "${kubectl[@]}" get configmap nacho-restore-check -o 'jsonpath={.data.cluster\.yaml}' |
    "${other[@]}" apply --filename - >/dev/null
  echo "== nacho-restore-copy in $outside"
  "${other[@]}" wait cluster/nacho-restore-copy --for=condition=Ready --timeout=15m >/dev/null
  copy() { "${other[@]}" exec nacho-restore-copy-1 --container postgres -- psql -X -q -tA nacho -c "$1"; }
  if [ "$(copy "select count(*) from nacho_restore_check.marks where at = '$mark'")" != 1 ]; then
    echo "the database from the copy outside the cluster lacks the mark $mark" >&2
    exit 1
  fi
  if [ "$(copy "select max(version_id) from goose_db_version")" != "$version" ]; then
    echo "the schema of the database from the copy outside the cluster is not at version $version" >&2
    exit 1
  fi
  echo "Database and files are back from the copy outside the cluster alone."
  exit 0
fi

if [ "$rehearsal" != check ] && "${kubectl[@]}" get cronjob nacho-backup-offsite >/dev/null 2>&1; then
  job nacho-backup-offsite 600
fi
job nacho-restore-check 1800
if "${kubectl[@]}" get cluster nacho-restore-copy >/dev/null 2>&1; then
  echo "the restore check left its copy nacho-restore-copy behind" >&2
  exit 1
fi
echo "Backup and restore as expected."
