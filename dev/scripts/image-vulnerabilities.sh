#!/usr/bin/env bash
# Checks an image for known vulnerabilities with Trivy (docs/specification.md 7.5): the system packages and the
# libraries compiled into the program, "high" and "critical" with a fix; .github/vulnerability-exceptions.txt holds the
# exceptions. Without a platform, the image is one that Docker already holds; with platforms, it is fetched from its
# registry and checked for each of them.
# Usage: image-vulnerabilities.sh <image> [<platform>...], for example … ghcr.io/…/server@sha256:… linux/amd64 linux/arm64
set -euo pipefail

# By digest: a tag of Trivy has been moved to a malicious image before (GHSA-69fq-xp46-6x23). It gets the image as a
# file, so neither Docker's socket nor the login of a registry.
trivy=ghcr.io/aquasecurity/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36

here=$(cd "$(dirname "$0")" && pwd)
image=$1
shift
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Joined with &&, because bash ignores errexit where the result is asked for (below): a failed `docker save` would leave
# the file of the platform before.
check() {
  echo "Checking $1" \
    && docker save --output "$work/image.tar" "$1" \
    && docker run --rm --volume "$work:/scan:ro" "$trivy" image --input /scan/image.tar --scanners vuln \
      --severity HIGH,CRITICAL --ignore-unfixed --format json --quiet | node "$here/vulnerabilities.mjs" image
}

if [ "$#" -eq 0 ]; then
  check "$image"
  exit
fi

# Each platform by the digest of its own manifest: which one a reference to all of them saves depends on the Docker.
manifests=$(docker buildx imagetools inspect --raw "$image")
failed=0
for platform in "$@"; do
  digest=$(jq -r --arg platform "$platform" \
    '.manifests[]? | select("\(.platform.os)/\(.platform.architecture)" == $platform) | .digest' <<<"$manifests")
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "$image has no single image for $platform" >&2; exit 1; }
  # Without the digest or tag of the reference; a colon before a slash belongs to a port.
  repository=${image%@*}
  [[ ${repository##*/} == *:* ]] && repository=${repository%:*}
  docker pull --quiet --platform "$platform" "$repository@$digest" >/dev/null
  echo "$platform:"
  check "$repository@$digest" || failed=1
done
exit "$failed"
