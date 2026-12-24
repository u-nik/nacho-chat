{{- /*
What the chart adds to the bundled NATS (docs/specification.md 5.8, 7.1): credentials for the roles and among the nodes,
and a monitoring port that answers only inside the pod. values.yaml hands the templates from nacho.natsServerConfig on
to the subchart, which renders them ($tplYamlSpread): in them, .Values are those under nats.
*/}}

{{- /* The name of the NATS subchart's resources, built the way the subchart builds it. */}}
{{- define "nacho.natsName" -}}
{{- if .Values.nats.fullnameOverride -}}
{{ .Values.nats.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else -}}
{{- $name := default "nats" .Values.nats.nameOverride -}}
{{ ternary .Release.Name (printf "%s-%s" .Release.Name $name) (contains $name .Release.Name) | trunc 63 | trimSuffix "-" }}
{{- end -}}
{{- end }}

{{- define "nacho.natsURL" -}}
{{- if .Values.nats.enabled -}}
nats://{{ include "nacho.natsName" . }}:4222
{{- else -}}
{{- $url := required "externalNats.url is missing (nats.enabled=false)" .Values.externalNats.url -}}
{{- /* Here and not in the values schema, which would repeat the address with its password. */ -}}
{{- if contains "@" $url -}}
{{- fail "externalNats.url carries credentials: put them into the Secret secrets.nats and set externalNats.auth" -}}
{{- end -}}
{{ $url }}
{{- end -}}
{{- end }}

{{- /* How the roles sign in to NATS: none, password (username and password) or credentials (a credentials file). */}}
{{- define "nacho.natsAuth" -}}
{{- if .Values.nats.enabled -}}
password
{{- else -}}
{{ .Values.externalNats.auth }}
{{- end -}}
{{- end }}

{{- /*
The Secret with what the roles sign in to NATS with. The bundled NATS reads the same one, and the subchart sees only
the values under nats: there the name stands under nats.credentials.secret.
*/}}
{{- define "nacho.natsSecret" -}}
{{- if .Values.nats.enabled -}}
{{- $name := .Values.nats.credentials.secret | default (include "nacho.natsName" .) -}}
{{- if and .Values.secrets.nats (ne .Values.secrets.nats $name) -}}
{{- fail "secrets.nats names the Secret of an external NATS; for the bundled one, set nats.credentials.secret" -}}
{{- end -}}
{{ $name }}
{{- else -}}
{{ .Values.secrets.nats | default (printf "%s-nats" (include "nacho.fullname" .)) }}
{{- end -}}
{{- end }}

{{/* The number of NATS nodes that store who is online: all nodes of the cluster. */}}
{{- define "nacho.natsReplicas" -}}
{{- $replicas := 1 -}}
{{- if not .Values.nats.enabled -}}
{{- $replicas = int .Values.externalNats.replicas -}}
{{- else if .Values.nats.config.cluster.enabled -}}
{{- $replicas = int .Values.nats.config.cluster.replicas -}}
{{- end -}}
{{- if not (has $replicas (list 1 3 5)) -}}
{{- fail (printf "NATS has %d nodes; JetStream spreads a store across 1, 3 or 5" $replicas) -}}
{{- end -}}
{{- $replicas -}}
{{- end }}

{{- /*
What the user of the roles may do: the subjects of apps/server/internal/events and the key-value store of presence,
nothing else. Only YAML in here: a test in that package compares it with the subjects, and with what docs/operations.md
says for an external NATS (chart_test.go).
*/}}
{{- define "nacho.natsPermissions" -}}
publish:
  allow:
    - evt.>
    - acct.*
    - typ.>
    - pres.*
    - sess.*.ended
    - tok.*.ended
    # The store of presence: make it, look it up, read and write its entries.
    - $JS.API.INFO
    - $JS.API.STREAM.INFO.KV_presence
    - $JS.API.STREAM.CREATE.KV_presence
    - $JS.API.STREAM.UPDATE.KV_presence
    - $JS.API.DIRECT.GET.KV_presence.>
    - $KV.presence.>
subscribe:
  allow:
    - evt.>
    - acct.*
    - typ.>
    - pres.*
    - sess.*.ended
    - tok.*.ended
    # The answers of the store.
    - _INBOX.>
{{- end }}

{{- /* Whether the monitoring port answers only inside the pod: always, unless its TLS says it is meant for others. */}}
{{- define "nacho.natsMonitorInside" -}}
{{- if and .Values.config.monitor.enabled (not .Values.config.monitor.tls.enabled) -}}
true
{{- end -}}
{{- end }}

{{- define "nacho.natsServerConfig" -}}
{{- if include "nacho.natsMonitorInside" . }}
http: "127.0.0.1:{{ .Values.config.monitor.port }}"
{{- end }}
{{- if .Values.credentials.required }}
authorization:
  users:
    - user: << $NACHO_QUOTED_USERNAME >>
      password: << $NACHO_QUOTED_PASSWORD >>
      permissions:
        {{- include "nacho.natsPermissions" . | nindent 8 }}
{{- end }}
{{- end }}

{{- /*
The nodes sign in to each other as well: whoever joined them as a node would hear and send everything, whatever the user
of the roles may do.
*/}}
{{- define "nacho.natsClusterConfig" -}}
{{- if .Values.credentials.required }}
authorization:
  user: nacho-node
  password: << $NACHO_QUOTED_ROUTE_PASSWORD >>
routes: << $NACHO_QUOTED_ROUTES >>
{{- end }}
{{- end }}

{{- /*
The Secret as variables, which the configuration of NATS refers to, so that no password stands in its ConfigMap. NATS
reads the value of a variable as a piece of configuration: without quotes, a password of digits alone would be a number
and stop it. Kubernetes fills $(…) in only from variables further up in the list, which the subchart sorts by name:
hence FROM_SECRET before QUOTED.
*/}}
{{- define "nacho.natsServerEnv" -}}
{{- if .Values.credentials.required }}
{{- $secret := .Values.credentials.secret | default (include "nats.fullname" .) }}
NACHO_FROM_SECRET_USERNAME:
  valueFrom: { secretKeyRef: { name: {{ $secret | quote }}, key: username } }
NACHO_FROM_SECRET_PASSWORD:
  valueFrom: { secretKeyRef: { name: {{ $secret | quote }}, key: password } }
NACHO_QUOTED_USERNAME: "'$(NACHO_FROM_SECRET_USERNAME)'"
NACHO_QUOTED_PASSWORD: "'$(NACHO_FROM_SECRET_PASSWORD)'"
{{- with .Values.config.cluster }}
{{- if .enabled }}
{{- $domain := $.Values.headlessService.name }}
{{- if .routeURLs.useFQDN }}
{{- $domain = printf "%s.%s.svc.%s" $domain (include "nats.namespace" $) .routeURLs.k8sClusterDomain }}
{{- end }}
{{- $routes := list }}
{{- range $node := until (int .replicas) }}
{{- $routes = append $routes (printf "'%s://nacho-node:$(NACHO_FROM_SECRET_ROUTE_PASSWORD)@%s-%d.%s:%d'" (ternary "tls" "nats" $.Values.config.cluster.tls.enabled) $.Values.statefulSet.name $node $domain (int $.Values.config.cluster.port)) }}
{{- end }}
NACHO_FROM_SECRET_ROUTE_PASSWORD:
  valueFrom: { secretKeyRef: { name: {{ $secret | quote }}, key: routePassword } }
NACHO_QUOTED_ROUTE_PASSWORD: "'$(NACHO_FROM_SECRET_ROUTE_PASSWORD)'"
NACHO_QUOTED_ROUTES: {{ printf "[%s]" (join ", " $routes) | quote }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}

{{- /* The probes of the subchart, asked from inside the pod, where the monitoring port still answers. */}}
{{- define "nacho.natsProbes" -}}
{{- if include "nacho.natsMonitorInside" . }}
{{- range $probe := list "startupProbe" "readinessProbe" "livenessProbe" }}
{{- with get $.Values.container $probe }}
{{ $probe }}:
  exec:
    command: [wget, -q, -O, /dev/null, {{ printf "http://127.0.0.1:%d%s" (int $.Values.config.monitor.port) .httpGet.path | quote }}]
{{- end }}
{{- end }}
{{- end }}
{{- end }}

{{- define "nacho.natsProbesPatch" -}}
{{- if include "nacho.natsMonitorInside" . }}
{{- range $probe := list "startupProbe" "readinessProbe" "livenessProbe" }}
- { op: remove, path: /{{ $probe }}/httpGet }
{{- end }}
{{- end }}
{{- end }}
