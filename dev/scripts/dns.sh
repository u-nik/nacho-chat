#!/bin/sh
# Pods erreichen einen öffentlichen Hostnamen unter demselben Namen wie der Browser: CoreDNS beantwortet
# ihn mit der Adresse des Ingress-Controllers. Nötig für Keycloak, dessen Name als Aussteller in jedem Token
# steht (docs/spezifikation.md 7.2).
#
# Aufruf: dns.sh <hostname> <kubeconfig> <kontext>. Datei und Kontext sind Pflicht, damit das Skript nie
# den Cluster trifft, auf den die Shell gerade zeigt.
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
grep -qF "$rule" "$tmp" || { echo "dns.sh: Corefile hat keine Zeile 'kubernetes …'" >&2; exit 1; }

kubectl -n kube-system create configmap coredns --from-file=Corefile="$tmp" --dry-run=client -o yaml \
  | kubectl -n kube-system replace -f -
kubectl -n kube-system rollout restart deployment/coredns
kubectl -n kube-system rollout status deployment/coredns --timeout=120s
