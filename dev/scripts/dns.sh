#!/bin/sh
# Pods reach a public host name under the same name as the browser: CoreDNS answers it with the address
# of the ingress controller. Needed for the identity provider of the browser tests (dev/scripts/provider-keycloak.sh),
# whose name is the issuer in every token: api fetches its discovery and keys under it (docs/specification.md 7.2).
#
# Usage: dns.sh <hostname> <kubeconfig> <context>. File and context are mandatory, so that the script never
# hits the cluster the shell happens to point at.
set -eu

host="$1"
kubeconfig="$2"
context="$3"

kubectl() {
  command kubectl --kubeconfig "$kubeconfig" --context "$context" "$@"
}
rule="rewrite name exact $host traefik.traefik.svc.cluster.local"

corefile=$(kubectl -n kube-system get configmap coredns -o jsonpath='{.data.Corefile}')
case "$corefile" in
  *"$rule"*) exit 0 ;;
esac

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
printf '%s\n' "$corefile" | awk -v rule="    $rule" '/^ *kubernetes / && !done { print rule; done = 1 } { print }' > "$tmp"
grep -qF "$rule" "$tmp" || { echo "dns.sh: Corefile has no line 'kubernetes …'" >&2; exit 1; }

kubectl -n kube-system create configmap coredns --from-file=Corefile="$tmp" --dry-run=client -o yaml \
  | kubectl -n kube-system replace -f -
kubectl -n kube-system rollout restart deployment/coredns
kubectl -n kube-system rollout status deployment/coredns --timeout=120s
