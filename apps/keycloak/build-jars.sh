#!/usr/bin/env bash
# Builds what an existing Keycloak needs from Nacho in its providers folder (docs/specification.md 5.3, 7.6): the theme
# as a JAR, with the captcha widget in it, and the captcha extension. File names and checksums of the third-party
# files come from the Dockerfile, as for the image; a file that does not match stops the build.
# Usage: build-jars.sh <output directory> <version>
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1"
out=$(cd "$1" && pwd)
version=$2

arg() { sed -n "s/^ARG $1=//p" "$here/Dockerfile"; }
verify() {
  if command -v sha256sum >/dev/null; then
    echo "$2  $1" | sha256sum -c --quiet -
  else
    echo "$2  $1" | shasum -a 256 -c --quiet -
  fi
}

extension=$(arg ALTCHA_EXTENSION)
widget=$(arg ALTCHA_WIDGET)
verify "$here/vendor/$extension" "$(arg ALTCHA_EXTENSION_SHA256)"
verify "$here/vendor/$widget" "$(arg ALTCHA_WIDGET_SHA256)"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/theme" "$work/META-INF"
cp -R "$here/themes/nacho" "$work/theme/nacho"
# Where the image puts it as well (Dockerfile): captcha.js loads it from next to itself.
cp "$here/vendor/$widget" "$work/theme/nacho/login/resources/js/altcha.min.js"
cat >"$work/META-INF/keycloak-themes.json" <<'JSON'
{ "themes": [{ "name": "nacho", "types": ["login", "email"] }] }
JSON
# The same bytes from the same sources: fixed times, sorted entries, no extra fields.
find "$work" -exec touch -t 198001010000 {} +
theme="$out/nacho-keycloak-theme-$version.jar"
rm -f "$theme"
(cd "$work" && find META-INF theme | LC_ALL=C sort | TZ=UTC zip -X -q "$theme" -@)
cp "$here/vendor/$extension" "$out/$extension"
echo "$theme"
echo "$out/$extension"
