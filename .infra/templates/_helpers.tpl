{{- define "nacho.labels" -}}
app.kubernetes.io/part-of: nacho
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end }}

{{/* Labels eines Bausteins: (dict "root" . "component" "api") */}}
{{- define "nacho.componentLabels" -}}
{{ include "nacho.selectorLabels" . }}
{{ include "nacho.labels" .root }}
{{- end }}

{{- define "nacho.selectorLabels" -}}
app.kubernetes.io/name: nacho
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/*
Öffentliche Origin eines Hostnamens, so wie ein Browser sie sendet, also ohne den Standardport:
(dict "root" . "host" .Values.hosts.app)
*/}}
{{- define "nacho.origin" -}}
{{- $port := toString .root.Values.publicPort -}}
https://{{ .host | lower }}{{ if and $port (ne $port "443") }}:{{ $port }}{{ end }}
{{- end }}

{{- define "nacho.issuer" -}}
{{ include "nacho.origin" (dict "root" . "host" .Values.hosts.auth) }}/realms/{{ .Values.keycloak.realm }}
{{- end }}

{{- define "nacho.serverImage" -}}
{{ .Values.image.server.repository }}:{{ .Values.image.server.tag | default .Chart.AppVersion }}
{{- end }}

{{- define "nacho.keycloakImage" -}}
{{ .Values.image.keycloak.repository }}:{{ .Values.image.keycloak.tag | default .Chart.AppVersion }}
{{- end }}

{{- define "nacho.dbHost" -}}
{{- if .Values.postgres.enabled -}}
nacho-postgres-rw
{{- else -}}
{{ required "postgres.external.host fehlt (postgres.enabled=false)" .Values.postgres.external.host }}
{{- end -}}
{{- end }}

{{- define "nacho.natsURL" -}}
{{- if .Values.nats.enabled -}}
nats://{{ .Values.nats.fullnameOverride }}:4222
{{- else -}}
{{ required "externalNats.url fehlt (nats.enabled=false)" .Values.externalNats.url }}
{{- end -}}
{{- end }}

{{/* So erreichen api und worker den Objektspeicher. */}}
{{- define "nacho.objectStoreEndpoint" -}}
{{- if .Values.objectStore.enabled -}}
http://nacho-object-store:9000
{{- else -}}
{{ required "objectStore.external.endpoint fehlt (objectStore.enabled=false)" .Values.objectStore.external.endpoint }}
{{- end -}}
{{- end }}

{{/* So erreichen Browser den Objektspeicher: Adresse ohne Pfad, der Bucket steht im Pfad jeder Datei. */}}
{{- define "nacho.objectStorePublicURL" -}}
{{- if .Values.objectStore.enabled -}}
{{ include "nacho.origin" (dict "root" . "host" .Values.hosts.files) }}
{{- else -}}
{{ .Values.objectStore.external.publicURL | default (include "nacho.objectStoreEndpoint" .) }}
{{- end -}}
{{- end }}

{{/* Auf so vielen Knoten von NATS liegt, wer online ist: auf allen des Clusters. */}}
{{- define "nacho.natsReplicas" -}}
{{- $replicas := 1 -}}
{{- if not .Values.nats.enabled -}}
{{- $replicas = int .Values.externalNats.replicas -}}
{{- else if .Values.nats.config.cluster.enabled -}}
{{- $replicas = int .Values.nats.config.cluster.replicas -}}
{{- end -}}
{{- if not (has $replicas (list 1 3 5)) -}}
{{- fail (printf "NATS hat %d Knoten; JetStream verteilt einen Speicher auf 1, 3 oder 5" $replicas) -}}
{{- end -}}
{{- $replicas -}}
{{- end }}

{{/* Verbindung zur Datenbank der Anwendung, ohne Login. */}}
{{- define "nacho.dbEnv" -}}
- name: NACHO_DB_HOST
  value: {{ include "nacho.dbHost" . | quote }}
- name: NACHO_DB_PORT
  value: {{ ternary 5432 .Values.postgres.external.port .Values.postgres.enabled | quote }}
- name: NACHO_DB_NAME
  value: {{ ternary "nacho" .Values.postgres.external.database .Values.postgres.enabled | quote }}
- name: NACHO_DB_SSLMODE
  value: {{ .Values.postgres.sslmode | quote }}
{{- end }}

{{- /* Wo worker clamd erreicht; leer ohne Virenscan. */}}
{{- define "nacho.clamdAddress" -}}
{{- if .Values.clamav.enabled -}}
nacho-clamd:3310
{{- else -}}
{{- .Values.clamav.external.address -}}
{{- end -}}
{{- end }}

{{- define "nacho.podSecurityContext" -}}
runAsNonRoot: true
seccompProfile:
  type: RuntimeDefault
{{- end }}

{{- define "nacho.containerSecurityContext" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop: [ALL]
{{- end }}

{{- /*
Die Annotationen eines Ingress mit der Grenze je IP-Adresse: die aus ingress.annotations und die Middleware der
Grenze. Nennt ingress.annotations schon Middlewares, kommt die Grenze dahinter: Eine Middleware davor, die etwa
die Adresse des Absenders richtet, wirkt so auch für sie.
*/}}
{{- define "nacho.signInAnnotations" -}}
{{- $annotations := deepCopy (.Values.ingress.annotations | default dict) }}
{{- $key := "traefik.ingress.kubernetes.io/router.middlewares" }}
{{- $middlewares := list }}
{{- with get $annotations $key }}
{{- $middlewares = append $middlewares . }}
{{- end }}
{{- $middlewares = append $middlewares (printf "%s-nacho-sign-in-limit@kubernetescrd" .Release.Namespace) }}
{{- $_ := set $annotations $key (join "," $middlewares) }}
{{- toYaml $annotations }}
{{- end }}
