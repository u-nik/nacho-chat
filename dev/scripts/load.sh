#!/usr/bin/env bash
# Lasttest gegen den lokalen Cluster (docs/spezifikation.md 4.1). nacho-load (apps/server/cmd/nacho-load) meldet
# die Mitglieder über die Datenbank an und spricht den Ingress an wie ein Browser.
#
# Es läuft in einem Container im Docker-Netz von kind und erreicht den Knoten dort direkt: Die Weiterleitung von
# Docker Desktop zum Laptop trägt nur etwa 1000 Verbindungen (VpnKitMaxConnections). Die Datenbank erreicht es
# über eine Port-Weiterleitung auf dem Laptop, mit dem Login der Anwendung aus ihrem Secret. Ein Bericht mit
# -report landet in dev/.local/load/.
# Aufruf: load.sh <kubeconfig> <context> <namespace> <origin> <ca> [Optionen von nacho-load]
set -euo pipefail

kubeconfig=$1
context=$2
namespace=$3
origin=$4
ca=$5
shift 5
kubectl=(kubectl --kubeconfig "$kubeconfig" --context "$context" --namespace "$namespace")
port=15432
out=dev/.local/load
mkdir -p "$out"

# Ein Programm für Linux, im Image des Servers gestartet, das der Cluster ohnehin hat.
arch=$(docker version --format '{{.Server.Arch}}')
(cd apps/server && CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -o "../../$out/nacho-load" ./cmd/nacho-load)
image=$("${kubectl[@]}" get deployment nacho-realtime -o jsonpath='{.spec.template.spec.containers[0].image}')
node="${context#kind-}-control-plane"
nodePort=$("${kubectl[@]}" --namespace traefik get service traefik -o jsonpath='{.spec.ports[?(@.name=="websecure")].nodePort}')

# Ihre Meldungen zu Verbindungen, die nacho-load am Ende schließt, gehören nicht in die Ausgabe.
"${kubectl[@]}" port-forward svc/nacho-postgres-rw "$port:5432" >/dev/null 2>&1 &
forward=$!
trap 'kill $forward 2>/dev/null || true' EXIT
for _ in $(seq 1 50); do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then break; fi
  sleep 0.2
done

user=$("${kubectl[@]}" get secret nacho-db-app -o jsonpath='{.data.username}' | base64 --decode)
PGPASSWORD=$("${kubectl[@]}" get secret nacho-db-app -o jsonpath='{.data.password}' | base64 --decode)
export PGPASSWORD
docker run --rm --network kind --workdir /out \
  --volume "$PWD/$out:/out" --volume "$ca:/ca.pem:ro" \
  --env PGPASSWORD --env "NACHO_LOAD_DATABASE_URL=host=host.docker.internal port=$port user=$user dbname=nacho sslmode=require" \
  --entrypoint /out/nacho-load "$image" \
  -origin "$origin" -ca /ca.pem -connect "$node:$nodePort" "$@"
