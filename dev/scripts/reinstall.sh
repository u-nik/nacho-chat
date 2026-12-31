#!/usr/bin/env bash
# Rehearses what stays when the chart goes (docs/specification.md 7.1), in the
# installation of task test:install:reinstall. "uninstall" makes a backup, checks an upgrade over a StatefulSet from
# before and that a changed name is refused, takes the release away and checks that the database, every volume and every
# generated Secret are still there, and that a new installation under another name is refused. "check", after the new
# installation, checks that it runs on the same ones and restores the database from the backup made before.
# Usage: reinstall.sh <kubeconfig> <context> <namespace> <directory> uninstall|check
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

kubeconfig=$1
context=$2
namespace=$3
# What "uninstall" writes and "check" reads.
kept=$4
step=$5
# This script takes a release away: helm gets the cluster from the same arguments as kubectl, never as a command from the
# caller, which could name another one.
helm=(helm --kubeconfig "$kubeconfig" --kube-context "$context" --namespace "$namespace")
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context" --namespace "$namespace")
restore=(dev/scripts/restore.sh "$kubeconfig" "$context" "$namespace")

# What must outlive the release, one per line with its UID: whatever is created anew gets another one. The volume of the
# search engine is none of it: it goes with the release, and worker makes its index again.
index=data-nacho-opensearch-0
held() {
  {
    "${kubectl[@]}" get clusters.postgresql.cnpg.io,objectstores.barmancloud.cnpg.io,persistentvolumeclaims -o json
    "${kubectl[@]}" get secrets --selector app.kubernetes.io/component=generated-secret -o json
    "${kubectl[@]}" get secret nacho-backup-region -o json
  } | jq -r 'if .kind == "List" then .items[] else . end
    | select(.kind != "PersistentVolumeClaim" or .metadata.name != "'"$index"'")
    | "\(.kind)/\(.metadata.name) \(.metadata.uid)"' | sort
}

# same <moment>: everything recorded before the release went is still what it was.
same() {
  if ! held | diff "$kept/held" - >&2; then
    echo "reinstall.sh: $1, the data are not those from before" >&2
    exit 1
  fi
}

# refused <message> <description> <helm arguments>...: Helm refuses before it changes anything, for the reason given.
refused() {
  local want=$1 what=$2 output
  shift 2
  if output=$("${helm[@]}" "$@" .infra --values "$kept/values.yaml" --dry-run=server 2>&1); then
    echo "reinstall.sh: $what: accepted, want a refusal" >&2
    exit 1
  elif ! grep -q -F -e "$want" <<<"$output"; then
    echo "reinstall.sh: $what: refused for another reason: $(tail -n 1 <<<"$output")" >&2
    exit 1
  fi
  echo "refused, as it should be: $what"
}

# upgraded: an upgrade goes through on a StatefulSet from before its claims carried the annotation of ArgoCD. Kubernetes
# refuses every change to volumeClaimTemplates, so the chart has to find the old one and leave it as it is.
upgraded() {
  "${kubectl[@]}" get statefulset nacho-object-store -o json | jq -e '
    if .spec.volumeClaimTemplates[0].metadata.annotations["argocd.argoproj.io/sync-options"] then . else
      error("the claims of nacho-object-store carry no annotation") end
    | del(.status, .spec.volumeClaimTemplates[].metadata.annotations)
    | .metadata |= {name, namespace, labels, annotations}' >"$kept/statefulset.json"
  "${kubectl[@]}" delete statefulset nacho-object-store --cascade=orphan
  "${kubectl[@]}" apply --server-side --field-manager=helm --filename "$kept/statefulset.json"
  "${helm[@]}" upgrade nacho .infra --values "$kept/values.yaml" --wait --timeout 5m >/dev/null
}

case "$step" in
  uninstall)
    "${restore[@]}" backup
    "${helm[@]}" get values nacho --output yaml >"$kept/values.yaml"
    held >"$kept/held"
    # Without these, the comparison below would pass on an installation that holds nothing.
    for name in Cluster/nacho-postgres ObjectStore/nacho-backup PersistentVolumeClaim/nacho-postgres-1 \
      PersistentVolumeClaim/data-nacho-object-store-0 PersistentVolumeClaim/data-nacho-backup-store-0 \
      Secret/nacho-app Secret/nacho-db-app Secret/nacho-db-migrate Secret/nacho-object-store \
      Secret/nacho-backup-store Secret/nacho-backup-region; do
      grep -q "^$name " "$kept/held" || { echo "reinstall.sh: the installation has no $name" >&2; exit 1; }
    done
    "${kubectl[@]}" get persistentvolumeclaim "$index" -o name

    echo "== helm upgrade over a StatefulSet from before"
    upgraded
    same "after the upgrade"

    other='Set fullnameOverride to "nacho" to keep the database'
    refused "$other" "an upgrade under another name" upgrade nacho --set fullnameOverride=acme

    echo "== helm uninstall"
    "${helm[@]}" uninstall nacho --wait --timeout 5m
    left=$("${kubectl[@]}" get deployments,statefulsets,cronjobs --selector app.kubernetes.io/instance=nacho -o name)
    if [ -n "$left" ]; then
      echo "reinstall.sh: helm uninstall left $left" >&2
      exit 1
    fi
    same "after helm uninstall"
    # Kubernetes takes it away once the pod is gone. What people wrote would stay behind in it otherwise.
    "${kubectl[@]}" wait --for=delete "persistentvolumeclaim/$index" --timeout 2m

    refused "$other" "a new installation under another name" install nacho --set fullnameOverride=acme
    refused "invalid ownership metadata" "another release over the data of this one" \
      install chat --set fullnameOverride=nacho
    ;;
  check)
    same "after the new installation"
    # The full backup is the one from before, and the WAL since then goes to the same place.
    "${restore[@]}" check
    echo "The new installation runs on the data of the one before."
    ;;
  *)
    echo "Usage: reinstall.sh <kubeconfig> <context> <namespace> <directory> uninstall|check" >&2
    exit 2
    ;;
esac
