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

{{- /*
Ein Objektspeicher mit RustFS: StatefulSet mit einem Volume je Pod und sein Service, für Dateien und für
Sicherungen. Mit replicas ab 4 bilden die Pods einen Verbund, der jedes Objekt mit Erasure Coding über alle verteilt
(docs/specification.md 10, Frage 2); sie finden sich über einen Headless Service. serviceName und
podManagementPolicy lassen sich an einem StatefulSet nicht ändern, und aus einem Laufwerk wird kein Verbund: Ein
einzelner Pod behält deshalb die Form, die er vor dem Verbund hatte.
(dict "root" . "component" "object-store" "secret" <Secret mit accessKey und secretKey> "values" <storage,
resources und replicas> "affinity" <Affinity des Pods oder nichts>)
*/}}
{{- define "nacho.rustfs" -}}
{{- $root := .root }}
{{- $replicas := int (.values.replicas | default 1) }}
{{- if or (lt $replicas 1) (and (gt $replicas 1) (lt $replicas 4)) (gt $replicas 16) }}
{{- fail (printf "%s: replicas ist 1 oder 4 bis 16; RustFS bildet einen Verbund erst ab vier Pods" .component) }}
{{- end }}
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: nacho-{{ .component }}
  labels:
    {{- include "nacho.componentLabels" (dict "root" $root "component" .component) | nindent 4 }}
spec:
  replicas: {{ $replicas }}
  {{- if gt $replicas 1 }}
  serviceName: nacho-{{ .component }}-peers
  # Ein Pod wird erst bereit, wenn er die anderen erreicht: Einer nach dem anderen gestartet, käme keiner hoch.
  podManagementPolicy: Parallel
  {{- else }}
  serviceName: nacho-{{ .component }}
  {{- end }}
  selector:
    matchLabels:
      {{- include "nacho.selectorLabels" (dict "component" .component) | nindent 6 }}
  template:
    metadata:
      labels:
        {{- include "nacho.componentLabels" (dict "root" $root "component" .component) | nindent 8 }}
    spec:
      automountServiceAccountToken: false
      {{- with $root.Values.imagePullSecrets }}
      imagePullSecrets:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      {{- with .affinity }}
      affinity:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      securityContext:
        {{- include "nacho.podSecurityContext" $root | nindent 8 }}
        # Nutzer des Image; das Volume gehört seiner Gruppe.
        runAsUser: 10001
        runAsGroup: 10001
        fsGroup: 10001
      containers:
        - name: rustfs
          image: "{{ $root.Values.image.objectStore.repository }}:{{ $root.Values.image.objectStore.tag }}"
          ports:
            - name: s3
              containerPort: 9000
          env:
            - name: RUSTFS_VOLUMES
              {{- if gt $replicas 1 }}
              value: "http://nacho-{{ .component }}-{0...{{ sub $replicas 1 }}}.nacho-{{ .component }}-peers.{{ $root.Release.Namespace }}.svc:9000/data"
              {{- else }}
              value: /data
              {{- end }}
            - name: RUSTFS_ADDRESS
              value: ":9000"
            - name: RUSTFS_CONSOLE_ENABLE
              value: "false"
            - name: RUSTFS_ACCESS_KEY
              valueFrom:
                secretKeyRef: { name: {{ .secret }}, key: accessKey }
            - name: RUSTFS_SECRET_KEY
              valueFrom:
                secretKeyRef: { name: {{ .secret }}, key: secretKey }
          startupProbe:
            httpGet: { path: /health, port: s3 }
            periodSeconds: 2
            failureThreshold: 30
          readinessProbe:
            httpGet: { path: /health, port: s3 }
            periodSeconds: 10
            timeoutSeconds: 3
          livenessProbe:
            httpGet: { path: /health, port: s3 }
            periodSeconds: 10
            timeoutSeconds: 3
          securityContext:
            {{- include "nacho.containerSecurityContext" $root | nindent 12 }}
          resources:
            {{- toYaml .values.resources | nindent 12 }}
          volumeMounts:
            - name: data
              mountPath: /data
            - name: logs
              mountPath: /logs
            - name: tmp
              mountPath: /tmp
      volumes:
        - name: logs
          emptyDir: {}
        - name: tmp
          emptyDir: {}
  volumeClaimTemplates:
    - metadata:
        name: data
      spec:
        accessModes: [ReadWriteOnce]
        {{- with .values.storage.storageClass }}
        storageClassName: {{ . }}
        {{- end }}
        resources:
          requests:
            storage: {{ .values.storage.size }}
---
apiVersion: v1
kind: Service
metadata:
  name: nacho-{{ .component }}
  labels:
    {{- include "nacho.componentLabels" (dict "root" $root "component" .component) | nindent 4 }}
spec:
  selector:
    {{- include "nacho.selectorLabels" (dict "component" .component) | nindent 4 }}
  ports:
    - name: s3
      port: 9000
      targetPort: s3
{{- if gt $replicas 1 }}
---
# Die Namen der einzelnen Pods, über die sie sich finden, auch bevor sie bereit sind.
apiVersion: v1
kind: Service
metadata:
  name: nacho-{{ .component }}-peers
  labels:
    {{- include "nacho.componentLabels" (dict "root" $root "component" .component) | nindent 4 }}
spec:
  clusterIP: None
  publishNotReadyAddresses: true
  selector:
    {{- include "nacho.selectorLabels" (dict "component" .component) | nindent 4 }}
  ports:
    - name: s3
      port: 9000
      targetPort: s3
---
# Von vier Pods darf einer fehlen; ohne zwei nimmt der Verbund nichts mehr an (Spezifikation 10, Frage 2).
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: nacho-{{ .component }}
  labels:
    {{- include "nacho.componentLabels" (dict "root" $root "component" .component) | nindent 4 }}
spec:
  maxUnavailable: 1
  selector:
    matchLabels:
      {{- include "nacho.selectorLabels" (dict "component" .component) | nindent 6 }}
{{- end }}
{{- end }}

{{/* So erreichen die Sicherungen ihren Objektspeicher. */}}
{{- define "nacho.backupStoreEndpoint" -}}
{{- if .Values.backup.store.enabled -}}
http://nacho-backup-store:9000
{{- else -}}
{{ required "backup.store.external.endpoint fehlt (backup.store.enabled=false)" .Values.backup.store.external.endpoint }}
{{- end -}}
{{- end }}

{{/* Ein Remote von rclone für einen S3-Speicher, aus der Umgebung: (dict "name" "FILES" "endpoint" … "region" … "secret" … "pathStyle" true) */}}
{{- define "nacho.rcloneRemote" -}}
- name: RCLONE_CONFIG_{{ .name }}_TYPE
  value: s3
- name: RCLONE_CONFIG_{{ .name }}_PROVIDER
  value: Other
- name: RCLONE_CONFIG_{{ .name }}_ENDPOINT
  value: {{ .endpoint | quote }}
- name: RCLONE_CONFIG_{{ .name }}_REGION
  value: {{ .region | quote }}
- name: RCLONE_CONFIG_{{ .name }}_FORCE_PATH_STYLE
  value: {{ .pathStyle | quote }}
- name: RCLONE_CONFIG_{{ .name }}_ACCESS_KEY_ID
  valueFrom:
    secretKeyRef: { name: {{ .secret }}, key: accessKey }
- name: RCLONE_CONFIG_{{ .name }}_SECRET_ACCESS_KEY
  valueFrom:
    secretKeyRef: { name: {{ .secret }}, key: secretKey }
{{- end }}
