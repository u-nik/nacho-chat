#!/bin/sh
# ID of an image from the content of its sources: without a change it stays the same, and `task deploy`
# rebuilds and rolls out nothing. Arguments are paths relative to the root of the repository.
set -eu

cd "$(git rev-parse --show-toplevel)"
# Files in the index and new, non-ignored files; shasum skips deleted ones with a message.
git ls-files -co --exclude-standard -z -- "$@" \
  | LC_ALL=C sort -z \
  | xargs -0 shasum -a 256 2>/dev/null \
  | shasum -a 256 \
  | cut -c1-12
