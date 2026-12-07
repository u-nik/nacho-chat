#!/usr/bin/env bash
# Load test against the local cluster (docs/specification.md 4.1). nacho-load (apps/server/cmd/nacho-load) signs
# the members in through the database and talks to the Ingress like a browser.
#
# It runs in a container in kind's Docker network and reaches the node there directly: Docker Desktop's
# forwarding to the laptop carries only about 1000 connections (VpnKitMaxConnections). It reaches the database
# through a port forward on the laptop, with the application's login from its Secret. A report with
# -report ends up in dev/.local/load/.
# Usage: load.sh <kubeconfig> <context> <namespace> <origin> <ca> [nacho-load options]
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

# A Linux program, started in the server image, which the cluster has anyway.
arch=$(docker version --format '{{.Server.Arch}}')
(cd apps/server && CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -o "../../$out/nacho-load" ./cmd/nacho-load)
image=$("${kubectl[@]}" get deployment nacho-realtime -o jsonpath='{.spec.template.spec.containers[0].image}')
node="${context#kind-}-control-plane"
nodePort=$("${kubectl[@]}" --namespace traefik get service traefik -o jsonpath='{.spec.ports[?(@.name=="websecure")].nodePort}')

# The port forward's messages about connections that nacho-load closes at the end do not belong in the output.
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
