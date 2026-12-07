#!/usr/bin/env bash
# Rehearses the backup in the local cluster (docs/specification.md 7.4): sync of the files, copy to
# "offsite" and a restore of the database from the backup, each as a job from the chart's
# CronJob. Usage: restore.sh <kubeconfig> <context> <namespace>
set -euo pipefail

kubeconfig=$1
context=$2
namespace=$3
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

# A job from the CronJob, until it is done; if it fails, its logs are shown.
job() {
  local cronjob=$1 seconds=$2 name
  name="$cronjob-test-$run"
  "${kubectl[@]}" create job "$name" --from="cronjob/$cronjob" >/dev/null
  echo "== $name"
  if [ "$(until_one_of "$seconds" Complete Failed "job/$name" -o 'jsonpath={.status.conditions[?(@.status=="True")].type}')" != Complete ]; then
    "${kubectl[@]}" logs "job/$name" --all-containers --tail=50 >&2 || true
    echo "$name did not complete" >&2
    exit 1
  fi
  "${kubectl[@]}" logs "job/$name" --tail=5
  "${kubectl[@]}" delete job "$name" --wait=false >/dev/null
}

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
if "${kubectl[@]}" get cronjob nacho-backup-offsite >/dev/null 2>&1; then
  job nacho-backup-offsite 600
fi
job nacho-restore-check 1800
if "${kubectl[@]}" get cluster nacho-restore-copy >/dev/null 2>&1; then
  echo "the restore check left its copy nacho-restore-copy behind" >&2
  exit 1
fi
echo "Backup and restore as expected."
