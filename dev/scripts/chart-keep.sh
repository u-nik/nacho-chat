#!/usr/bin/env bash
# Checks what the chart keeps when the release goes, its name changes or ArgoCD prunes (docs/specification.md 7.1,
# postgres.keepOnUninstall): the Cluster of CloudNativePG and what it writes its backup with, nothing else and nothing
# with the switch off; and that the volumes of the storages are left when their StatefulSet goes. That the data are
# there again after a new installation, and that the chart refuses a changed name, needs a cluster: task
# test:install:reinstall.
# Usage: chart-keep.sh <helm command>
set -euo pipefail

helm=$1
failed=0
production=(--values .infra/values-production.yaml)

render() {
  # shellcheck disable=SC2086 # the helm command is a word list on purpose
  $helm template nacho .infra --namespace nacho --set checkAPIs=false --set smtp.host=smtp.nacho.example "$@"
}

# The manifests that contain a line, as <kind>/<name>, sorted and on one line.
manifests_with() {
  awk -v line="$1" '
    /^---/ { kind = ""; name = "" }
    /^kind: / { kind = $2 }
    /^  name: / && name == "" { name = $2 }
    $0 == line { print kind "/" name }' | sort | tr '\n' ' ' | sed 's/ $//'
}

# expect <manifests> <description> [helm arguments]: exactly these carry the annotation of Helm and those of ArgoCD.
expect() {
  local want=$1 what=$2 rendered line got
  shift 2
  if ! rendered=$(render "$@"); then
    echo "chart-keep: $what: the chart does not render" >&2
    failed=1
    return
  fi
  for line in '    helm.sh/resource-policy: keep' \
    '    argocd.argoproj.io/sync-options: Prune=false,Delete=false'; do
    got=$(manifests_with "$line" <<<"$rendered")
    if [ "$got" != "$want" ]; then
      echo "chart-keep: $what: '${line#    }' is on '$got', want '$want'" >&2
      failed=1
    fi
  done
}

# Without the value, for example from --reuse-values, the database would go with the release and nobody would notice.
if render --set postgres.keepOnUninstall=null >/dev/null 2>&1; then
  echo "chart-keep: the chart renders without postgres.keepOnUninstall, want a refusal" >&2
  failed=1
fi

backed_up="Cluster/nacho-postgres ObjectStore/nacho-backup Secret/nacho-backup-region"
expect "Cluster/nacho-postgres" "the defaults, without backup"
expect "$backed_up" "the production profile: what the backup needs as well" "${production[@]}"
expect "" "postgres.keepOnUninstall off" "${production[@]}" --set postgres.keepOnUninstall=false
expect "" "every data store outside the chart" "${production[@]}" --values tests/chart/external.yaml

# The volumes of the file storage and of the backup storage come from volumeClaimTemplates: Kubernetes leaves them when
# the StatefulSet goes, unless its persistentVolumeClaimRetentionPolicy says otherwise, and ArgoCD because of the
# annotation, whatever postgres.keepOnUninstall says.
stores=$(render "${production[@]}" --set postgres.keepOnUninstall=false)
for line in '  volumeClaimTemplates:' '          argocd.argoproj.io/sync-options: Prune=false,Delete=false'; do
  got=$(manifests_with "$line" <<<"$stores")
  if [ "$got" != "StatefulSet/nacho-backup-store StatefulSet/nacho-object-store" ]; then
    echo "chart-keep: '${line#"${line%%[! ]*}"}' is in '$got', want the file storage and the backup storage" >&2
    failed=1
  fi
done
if grep -E 'when(Deleted|Scaled): *"?Delete' <<<"$stores" >&2; then
  echo "chart-keep: a StatefulSet deletes its volumes" >&2
  failed=1
fi

exit "$failed"
