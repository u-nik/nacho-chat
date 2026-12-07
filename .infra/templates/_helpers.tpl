{{- define "nacho.labels" -}}
app.kubernetes.io/part-of: nacho
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end }}

{{/* Labels of a component: (dict "root" . "component" "api") */}}
{{- define "nacho.componentLabels" -}}
{{ include "nacho.selectorLabels" . }}
{{ include "nacho.labels" .root }}
{{- end }}

{{- define "nacho.selectorLabels" -}}
app.kubernetes.io/name: nacho
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/*
Public origin of a host name as a browser sends it, that is, without the default port:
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
{{ required "postgres.external.host is missing (postgres.enabled=false)" .Values.postgres.external.host }}
{{- end -}}
{{- end }}

{{- define "nacho.natsURL" -}}
{{- if .Values.nats.enabled -}}
nats://{{ .Values.nats.fullnameOverride }}:4222
{{- else -}}
{{ required "externalNats.url is missing (nats.enabled=false)" .Values.externalNats.url }}
{{- end -}}
{{- end }}

{{/* How api and worker reach the object storage. */}}
{{- define "nacho.objectStoreEndpoint" -}}
{{- if .Values.objectStore.enabled -}}
http://nacho-object-store:9000
{{- else -}}
{{ required "objectStore.external.endpoint is missing (objectStore.enabled=false)" .Values.objectStore.external.endpoint }}
{{- end -}}
{{- end }}

{{/* How browsers reach the object storage: address without a path; the bucket is in the path of every file. */}}
{{- define "nacho.objectStorePublicURL" -}}
{{- if .Values.objectStore.enabled -}}
{{ include "nacho.origin" (dict "root" . "host" .Values.hosts.files) }}
{{- else -}}
{{ .Values.objectStore.external.publicURL | default (include "nacho.objectStoreEndpoint" .) }}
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

{{/* Connection to the application's database, without the login. */}}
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

{{- /* Where worker reaches clamd; empty without a virus scan. */}}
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
The annotations of an Ingress with the limit per IP address: those from ingress.annotations and the limit's
middleware. If ingress.annotations already names middlewares, the limit comes after them: a middleware before it
that, for example, corrects the sender's address thus also takes effect for the limit.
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
An object store with RustFS: StatefulSet with one volume per pod and its Service, for files and for backups.
With replicas of 4 or more, the pods form a distributed setup that spreads every object across all of them with
erasure coding (docs/specification.md 10, question 2); they find each other through a headless Service. serviceName
and podManagementPolicy cannot be changed on a StatefulSet, and a single drive does not become a distributed setup:
a single pod therefore keeps the shape it had before the distributed setup.
(dict "root" . "component" "object-store" "secret" <Secret with accessKey and secretKey> "values" <storage,
resources and replicas> "affinity" <affinity of the pod or nothing>)
*/}}
{{- define "nacho.rustfs" -}}
{{- $root := .root }}
{{- $replicas := int (.values.replicas | default 1) }}
{{- if or (lt $replicas 1) (and (gt $replicas 1) (lt $replicas 4)) (gt $replicas 16) }}
{{- fail (printf "%s: replicas is 1 or 4 to 16; RustFS forms a distributed setup only from four pods on" .component) }}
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
  # A pod only becomes ready once it reaches the others: started one after the other, none would come up.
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
        # The image's user; the volume belongs to its group.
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
# The names of the individual pods, through which they find each other, even before they are ready.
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
# One of four pods may be missing; without two, the distributed setup no longer accepts anything
# (specification 10, question 2).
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

{{/* How the backups reach their object storage. */}}
{{- define "nacho.backupStoreEndpoint" -}}
{{- if .Values.backup.store.enabled -}}
http://nacho-backup-store:9000
{{- else -}}
{{ required "backup.store.external.endpoint is missing (backup.store.enabled=false)" .Values.backup.store.external.endpoint }}
{{- end -}}
{{- end }}

{{/*
An rclone remote for S3 storage, from the environment:
(dict "name" "FILES" "endpoint" … "region" … "secret" … "pathStyle" true)
*/}}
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
