#!/usr/bin/env bash
# Checks which images the chart names (docs/specification.md 7.6): without values of the installation's own those of
# .infra/files/image-values.yaml, each with its digest; with another repository or tag never the digest of the chart's
# image, which would pull that one under the new name.
# Usage: chart-images.sh <helm command>
set -euo pipefail

helm=$1
defaults=.infra/files/image-values.yaml
failed=0

# The images of the chart, without quotes. The value set runs every component at least once.
images() {
  # shellcheck disable=SC2086 # the helm command is a word list on purpose
  $helm template nacho .infra --set checkAPIs=false --values .infra/values-production.yaml \
    --values tests/chart/calls.yaml --set opensearch.enabled=true "$@" | sed -n -E 's/^ *(- )?(image|imageName): "?([^"]+)"?$/\3/p' | sort -u
}

fail() {
  echo "chart-images: $1" >&2
  failed=1
}

# expect <description> <image> <values...>: with the values, the chart names the image.
expect() {
  local what=$1 want=$2
  shift 2
  local got
  got=$(images "$@")
  grep -q -x -F -e "$want" <<<"$got" || fail "$what: no $want among"$'\n'"$got"
}

default() { sed -n "/^$1:\$/,/^  image: /s/^  image: //p" "$defaults"; }

rendered=$(images)
named=$(sed -n 's/^  image: //p' "$defaults")
[ -n "$named" ] || fail "$defaults names no image"
while read -r image; do
  grep -q -x -F -e "$image" <<<"$rendered" || fail "$defaults names $image, which no component uses"
done <<<"$named"
# The server's image carries the version of the chart, NATS' come with its chart.
others=$(grep -v -x -F -e "$named" <<<"$rendered" | grep -v -E '^(ghcr\.io/u-nik/nacho-chat/server|nats|natsio/[a-z-]+):' || true)
[ -z "$others" ] || fail "images without a digest in $defaults: $others"

digest=sha256:2222222222222222222222222222222222222222222222222222222222222222
rclone=$(default rclone)
tagged=${rclone%@*}
repository=${tagged%:*}
expect "another tag goes without the chart's digest" "$repository:0.0.1" --set image.rclone.tag=0.0.1
expect "another repository goes without the chart's digest" "registry.example.com:5000/rclone:${tagged##*:}" \
  --set image.rclone.repository=registry.example.com:5000/rclone
expect "another digest replaces the chart's" "$tagged@$digest" --set "image.rclone.digest=$digest"
expect "another tag with its digest" "$repository:0.0.1@$digest" --set image.rclone.tag=0.0.1 \
  --set "image.rclone.digest=$digest"
expect "a mirror keeps the chart's digest" "registry.example.com/mirror/${rclone#*/}" \
  --set imageRegistry=registry.example.com/mirror
expect "another PostgreSQL goes without the chart's digest" registry.example.com/postgresql:18.0 \
  --set image.postgres=registry.example.com/postgresql:18.0

exit "$failed"
