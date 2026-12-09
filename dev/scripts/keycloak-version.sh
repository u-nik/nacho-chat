#!/usr/bin/env bash
# The range of an existing Keycloak (docs/specification.md 5.3): from the minimum, which only the annotation
# keycloakMinimumVersion in .infra/Chart.yaml states, up to the version the image bundles (apps/keycloak/Dockerfile).
#   minimum, bundled         print the version
#   image <minimum|bundled|version>
#                            print the official image of that Keycloak; the bundled one with the digest from the
#                            Dockerfile
#   check                    every statement of the range in the docs and the values names the minimum
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

minimum() {
  local version
  version=$(sed -n 's/^  keycloakMinimumVersion: "\([^"]*\)"$/\1/p' .infra/Chart.yaml)
  [ -n "$version" ] || {
    echo "keycloak-version.sh: .infra/Chart.yaml has no annotation keycloakMinimumVersion" >&2
    exit 1
  }
  echo "$version"
}

bundled_image() {
  local image
  image=$(sed -n 's/^ARG KEYCLOAK_IMAGE=//p' apps/keycloak/Dockerfile)
  [ -n "$image" ] || {
    echo "keycloak-version.sh: apps/keycloak/Dockerfile has no ARG KEYCLOAK_IMAGE" >&2
    exit 1
  }
  echo "$image"
}

bundled() {
  local image
  image=$(bundled_image)
  image=${image%@*}
  echo "${image##*:}"
}

image() {
  case "$1" in
    bundled) bundled_image ;;
    minimum) echo "quay.io/keycloak/keycloak:$(minimum)" ;;
    *)
      [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
        echo "keycloak-version.sh: '$1' is neither minimum, bundled nor a version such as 26.8.2" >&2
        exit 1
      }
      echo "quay.io/keycloak/keycloak:$1"
      ;;
  esac
}

# The range is stated as "from (version) X.Y.Z on", "from X.Y.Z to" or "from version X.Y.Z up to", across line
# breaks. Each file must state it at least once, so that a rewording cannot let the check pass without looking. The
# section "## Changes" of the specification is left out: its entries keep the minimum of their time.
check() {
  local want failed=0 file found
  want=$(minimum)
  for file in docs/specification.md docs/operations.md .infra/values.yaml; do
    found=$(awk '/^## / { changes = ($0 == "## Changes") } !changes' "$file" | tr -s ' \n#' ' ' |
      grep -oE 'from (version )?[0-9]+\.[0-9]+\.[0-9]+ (on|to|up to)' || true)
    if [ -z "$found" ]; then
      echo "$file no longer states the range of an existing Keycloak (from version $want on)" >&2
      failed=1
      continue
    fi
    while read -r statement; do
      if [[ "$statement" != *" $want "* ]]; then
        echo "$file: \"$statement\", but the minimum in .infra/Chart.yaml is $want" >&2
        failed=1
      fi
    done <<<"$found"
  done
  return "$failed"
}

case "${1:-}" in
  minimum) minimum ;;
  bundled) bundled ;;
  image) image "${2:-}" ;;
  check) check ;;
  *)
    echo "Usage: keycloak-version.sh minimum | bundled | image <minimum|bundled|version> | check" >&2
    exit 2
    ;;
esac
