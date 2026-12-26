#!/bin/sh
# Names that only the local cluster knows, in its CoreDNS.
#
# <hostname>: pods reach a public host name under the same name as the browser, at the address of the ingress
# controller. Needed for the identity provider of the browser tests (dev/scripts/provider-keycloak.sh), whose name is the
# issuer in every token: api fetches its discovery and keys under it (docs/specification.md 7.2).
# <zone>=<address>: the name server at the address answers for the zone and everything below it. Needed for the domains
# that the browser tests prove (dev/manifests/test-dns.yaml).
#
# Usage: dns.sh <hostname>|<zone>=<address> <kubeconfig> <context>. File and context are mandatory, so that the script
# never hits the cluster the shell happens to point at.
set -eu

name="$1"
kubeconfig="$2"
context="$3"

kubectl() {
  command kubectl --kubeconfig "$kubeconfig" --context "$context" "$@"
}

corefile=$(kubectl -n kube-system get configmap coredns -o jsonpath='{.data.Corefile}')
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

case "$name" in
  *=*)
    line="${name%%=*}:53 {"
    { printf '%s\n' "$corefile"; printf '%s\n    errors\n    forward . %s\n}\n' "$line" "${name#*=}"; } > "$tmp"
    ;;
  *)
    line="rewrite name exact $name traefik.traefik.svc.cluster.local"
    printf '%s\n' "$corefile" | awk -v rule="    $line" '/^ *kubernetes / && !done { print rule; done = 1 } { print }' > "$tmp"
    grep -qF "$line" "$tmp" || { echo "dns.sh: Corefile has no line 'kubernetes …'" >&2; exit 1; }
    ;;
esac
case "$corefile" in
  *"$line"*) exit 0 ;;
esac

kubectl -n kube-system create configmap coredns --from-file=Corefile="$tmp" --dry-run=client -o yaml \
  | kubectl -n kube-system replace -f -
kubectl -n kube-system rollout restart deployment/coredns
kubectl -n kube-system rollout status deployment/coredns --timeout=120s
