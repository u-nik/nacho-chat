#!/usr/bin/env bash
# Runs the script of the chart check (dev/scripts/chart-validate.sh) with a kubeconform that answers as the real one
# does when GitHub delivers a schema late or never, and when a manifest is wrong (task chart:validate).
# Usage: chart-validate-test.sh <chart-validate.sh>
set -euo pipefail

script=$PWD/$1
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT

mkdir "$root/bin"
printf '#!/bin/sh\nexit 0\n' | tee "$root/bin/helm" >"$root/bin/sleep"
# Fails as many times as STATE says, with the words in SAYS, and notes its runs. INFO is what it says about itself.
cat >"$root/bin/docker" <<'STUB'
#!/usr/bin/env bash
if [ "$1" = info ]; then echo "${INFO:-[name=seccomp,profile=builtin]}"; exit 0; fi
echo "$*" >>"$RUNS"
failures=$(cat "$STATE")
[ "$failures" -gt 0 ] || exit 0
echo $((failures - 1)) >"$STATE"
echo "stdin - Service a $SAYS"
exit 1
STUB
chmod +x "$root/bin/"*

# check <case> <failures> <what kubeconform says> <exit status> <runs of kubeconform beyond one per value set>
check() {
  local status=0 sets runs
  echo "$2" >"$root/state"
  : >"$root/runs"
  (cd "$root" && env PATH="$root/bin:$PATH" STATE="$root/state" RUNS="$root/runs" SAYS="$3" \
    bash "$script" helm kubeconform 1.36.0) >"$root/log" 2>&1 || status=$?
  sets=$(grep -c '^Kubernetes 1.36.0: ' "$root/log" || true)
  runs=$(wc -l <"$root/runs")
  if [ "$status" != "$4" ] || [ "$((runs - sets))" != "$5" ] || ! grep -q -F -e "$3" "$root/log"; then
    echo "FAIL: $1: status $status instead of $4, $runs runs for $sets value sets, or the log does not say '$3'" >&2
    sed 's/^/    /' "$root/log" >&2
    exit 1
  fi
}

refused="failed validation: failed downloading schema at https://raw.githubusercontent.com/a.json: giving up"
check "everything is valid" 0 "" 0 0
check "a schema arrives at the third attempt" 2 "$refused" 0 2
check "a schema of the first value set never arrives" 3 "$refused" 1 2
check "GitHub delivers nothing" 1000 "$refused" 1 2
check "a manifest is wrong" 1 "is invalid: problem validating schema. Check JSON formatting: additional properties" 1 0
check "a schema does not exist" 1 "failed validation: could not find schema for Service" 1 0

# The files of the cache belong to whoever runs the check, in rootless Docker too.
for case in "$(id -u):$(id -g)|" "0:0|[name=seccomp,profile=builtin name=rootless name=cgroupns]"; do
  INFO=${case#*|} check "docker says '${case#*|}'" 0 "" 0 0
  if grep -v -q -F -e " --user ${case%%|*} " "$root/runs"; then
    echo "FAIL: docker says '${case#*|}': kubeconform does not run as ${case%%|*}" >&2
    exit 1
  fi
done
echo "chart-validate.sh: 8 cases as expected."
