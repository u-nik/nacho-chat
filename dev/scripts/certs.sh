#!/bin/sh
# Certificate for the local host names from the mkcert certificate authority, plus the authority's
# certificate for the pods. Run `mkcert -install` once beforehand so that the browser trusts it.
set -eu

dir="$1"
mkdir -p "$dir"
if [ ! -f "$dir/tls.crt" ] || [ ! -f "$dir/tls.key" ]; then
  mkcert -cert-file "$dir/tls.crt" -key-file "$dir/tls.key" "*.nacho.localhost"
fi
cp "$(mkcert -CAROOT)/rootCA.pem" "$dir/ca.pem"
