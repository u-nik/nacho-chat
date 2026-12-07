#!/usr/bin/env bash
# Probt die Sicherung im lokalen Cluster (docs/spezifikation.md 7.4): Abgleich der Dateien, Kopie nach
# „außerhalb“ und eine Wiederherstellung der Datenbank aus der Sicherung, jeweils als Job aus dem CronJob des
# Charts. Aufruf: restore.sh <kubeconfig> <context> <namespace>
set -euo pipefail

kubeconfig=$1
context=$2
namespace=$3
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context" --namespace "$namespace")
run=$(date +%s)

# Wartet höchstens $1 Sekunden, bis kubectl get mit den übrigen Argumenten einen der Zustände $2 oder $3 nennt,
# und gibt ihn aus: Gescheitert ist ein Job oft schon nach Sekunden.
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
  echo "Zeit abgelaufen"
}

# Ein Job aus dem CronJob, bis er fertig ist; scheitert er, stehen seine Logs da.
job() {
  local cronjob=$1 seconds=$2 name
  name="$cronjob-test-$run"
  "${kubectl[@]}" create job "$name" --from="cronjob/$cronjob" >/dev/null
  echo "== $name"
  if [ "$(until_one_of "$seconds" Complete Failed "job/$name" -o 'jsonpath={.status.conditions[?(@.status=="True")].type}')" != Complete ]; then
    "${kubectl[@]}" logs "job/$name" --all-containers --tail=50 >&2 || true
    echo "$name ist nicht durchgelaufen" >&2
    exit 1
  fi
  "${kubectl[@]}" logs "job/$name" --tail=5
  "${kubectl[@]}" delete job "$name" --wait=false >/dev/null
}

# Eine Vollsicherung jetzt, wie sie der Chart jede Nacht macht: Ohne sie lässt sich nichts wiederherstellen.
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
  echo "die Probe hat ihre Kopie nacho-restore-copy liegen lassen" >&2
  exit 1
fi
echo "Sicherung und Wiederherstellung wie erwartet."
