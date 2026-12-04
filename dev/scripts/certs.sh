#!/bin/sh
# Zertifikat für die lokalen Hostnamen aus der Zertifizierungsstelle von mkcert, dazu deren Zertifikat für
# die Pods. Einmal vorab `mkcert -install`, damit der Browser ihr vertraut.
set -eu

dir="$1"
mkdir -p "$dir"
if [ ! -f "$dir/tls.crt" ] || [ ! -f "$dir/tls.key" ]; then
  mkcert -cert-file "$dir/tls.crt" -key-file "$dir/tls.key" "*.nacho.localhost"
fi
cp "$(mkcert -CAROOT)/rootCA.pem" "$dir/ca.pem"
