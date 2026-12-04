#!/bin/sh
# Kennung eines Image aus dem Inhalt seiner Quellen: Ohne Änderung bleibt sie gleich, und `task deploy`
# baut und rollt nichts neu aus. Argumente sind Pfade relativ zur Wurzel des Repositorys.
set -eu

cd "$(git rev-parse --show-toplevel)"
# Dateien im Index und neue, nicht ignorierte Dateien; gelöschte überspringt shasum mit einer Meldung.
git ls-files -co --exclude-standard -z -- "$@" \
  | LC_ALL=C sort -z \
  | xargs -0 shasum -a 256 2>/dev/null \
  | shasum -a 256 \
  | cut -c1-12
