#!/usr/bin/env bash
# Writes the report of cargo audit about the desktop client's Cargo.lock to standard output, as JSON for
# vulnerabilities.mjs (task vulnerabilities:desktop). It runs the program RustSec publishes instead of building it, so
# that `task check` needs no Rust; the program and the advisories stay in the folder.
# Usage: cargo-audit.sh <folder>
set -euo pipefail

version=0.23.0
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) target=aarch64-apple-darwin sum=84101204e5b8013c9a8d7251766aebdef3e7fa1a3ef040cde44d65b48b8c4056 ;;
  Darwin-x86_64) target=x86_64-apple-darwin sum=845ec02452dd233c292be887700ac99a38a697299423081ee0d8ea1a0c961464 ;;
  Linux-aarch64) target=aarch64-unknown-linux-gnu sum=00eff3158429b9629abe8748e971f29f99ee53d4cff54a25072cbb15167bdda8 ;;
  Linux-x86_64) target=x86_64-unknown-linux-musl sum=4f01c74ed84b2dffd0b1d37012a62cdf2a92c96e25bdf8eec7fcc0d4d3eb7811 ;;
  *) echo "RustSec publishes no cargo audit for $(uname -s) on $(uname -m)" >&2; exit 1 ;;
esac

mkdir -p "$1"
folder=$(cd "$1" && pwd)
program=$folder/cargo-audit-$version
if [ ! -x "$program" ]; then
  # In the folder, so that the program moves to its name in one step.
  work=$(mktemp -d "$folder/download.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  name=cargo-audit-$target-v$version
  curl -fsSL --retry 3 --output "$work/$name.tgz" \
    "https://github.com/rustsec/rustsec/releases/download/cargo-audit%2Fv$version/$name.tgz"
  echo "$sum  $work/$name.tgz" | shasum -a 256 --check --status \
    || { echo "The checksum of $name.tgz is not the one in cargo-audit.sh" >&2; exit 1; }
  tar -xzf "$work/$name.tgz" -C "$work"
  mv "$work/$name/cargo-audit" "$program"
fi

# Where .cargo/audit.toml sets the severity from which a vulnerability counts.
cd "$(dirname "$0")/../../apps/desktop/src-tauri"
# It exits with 1 both for a vulnerability and for an error; after an error there is no report, which
# vulnerabilities.mjs refuses.
"$program" audit --json --db "$folder/advisory-db" || true
