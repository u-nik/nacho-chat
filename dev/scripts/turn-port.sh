#!/bin/sh
# Browsers reach TURN over TLS only on port 443: LiveKit names no other port to them (docs/specification.md 5.15),
# while the local cluster's ingress controller listens on 8443 of the laptop (dev/kind-config.yaml). A container in
# kind's Docker network forwards 127.0.0.1:443 to the ingress controller's port on the node, so that a browser on the
# laptop sends the media of calls through TURN, the only way it reaches the media server of the local cluster
# (dev/values.local.yaml). The container restarts with Docker and goes with the cluster (task down).
#
# If something else already listens on port 443 of the laptop, or Docker cannot take the port, nothing is forwarded:
# calls in the local browser then connect without sound and picture. The script only warns and leaves whatever
# listens there alone; a later `task platform` tries again.
#
# Usage: turn-port.sh start|stop <cluster>
set -eu

action=$1
cluster=$2
name="$cluster-turn-port"
image=alpine/socat:1.8.0.3@sha256:beb4a68d9e4fe6b0f21ea774a0fde6c31f580dde6368939ed70100c5385b015e
# Traefik's entry point websecure on the node (dev/traefik-values.yaml).
node_port=30443

warn() {
  echo "turn-port.sh: $1; calls in the local browser connect without sound and picture (docs/operations.md, Calls)" >&2
}

case "$action" in
  start)
    docker rm --force "$name" >/dev/null 2>&1 || true
    if nc -z -w 2 127.0.0.1 443 >/dev/null 2>&1; then
      warn "something else listens on port 443 of the laptop"
      exit 0
    fi
    if ! docker run --detach --name "$name" --network kind --restart unless-stopped --publish 127.0.0.1:443:443 \
      "$image" TCP-LISTEN:443,fork,reuseaddr "TCP:$cluster-control-plane:$node_port" >/dev/null; then
      docker rm --force "$name" >/dev/null 2>&1 || true
      warn "Docker cannot take port 443 of the laptop"
    fi
    ;;
  stop)
    docker rm --force "$name" >/dev/null 2>&1 || true
    ;;
  *)
    echo "Usage: turn-port.sh start|stop <cluster>" >&2
    exit 2
    ;;
esac
