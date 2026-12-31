{{- /*
The prefix of every name the chart creates: the release name, or <release>-nacho if the release name does not
contain "nacho"; fullnameOverride replaces it. A release named nacho thus keeps the names nacho-api, nacho-postgres
and so on, and two releases in one namespace do not collide (docs/specification.md 7.6). The longest names built
from it (the CronJob <prefix>-backup-offsite and its jobs) must stay within Kubernetes' limits, hence 30 characters.
*/}}
{{- define "nacho.fullname" -}}
{{- $name := .Values.fullnameOverride -}}
{{- if not $name -}}
{{- $name = ternary .Release.Name (printf "%s-nacho" .Release.Name) (contains "nacho" .Release.Name) -}}
{{- end -}}
{{- if gt (len $name) 30 -}}
{{- fail (printf "the name prefix %q is longer than 30 characters: choose a shorter release name or set fullnameOverride" $name) -}}
{{- end -}}
{{- $name -}}
{{- end }}

{{- /*
Labels every resource of the chart carries: commonLabels and the chart's own, which win. The schema keeps
commonLabels out of the chart's prefixes (app.kubernetes.io/, helm.sh/), so they never touch a selector.
*/}}
{{- define "nacho.commonLabels" -}}
{{- $labels := dict "app.kubernetes.io/part-of" "nacho" "app.kubernetes.io/managed-by" .Release.Service "helm.sh/chart" (printf "%s-%s" .Chart.Name .Chart.Version) }}
{{- toYaml (merge $labels (.Values.commonLabels | default dict)) }}
{{- end }}

{{- /* Labels of a resource that belongs to no single component. */}}
{{- define "nacho.labels" -}}
app.kubernetes.io/instance: {{ .Release.Name }}
{{ include "nacho.commonLabels" . }}
{{- end }}

{{- /*
The annotations that keep the database when the release goes, its name changes or ArgoCD prunes
(postgres.keepOnUninstall, docs/specification.md 7.1): on the Cluster, whose volumes go with it, and on what it needs to
go on writing its backup. Neither Helm nor ArgoCD then deletes them; nothing without the switch.
*/}}
{{- define "nacho.keepAnnotations" -}}
{{- if .Values.postgres.keepOnUninstall -}}
helm.sh/resource-policy: keep
{{ include "nacho.argoKeepAnnotation" . }}
{{- end -}}
{{- end }}

{{- define "nacho.argoKeepAnnotation" -}}
argocd.argoproj.io/sync-options: Prune=false,Delete=false
{{- end }}

{{- /* What selects the pods of a component: (dict "root" . "component" "api") */}}
{{- define "nacho.selectorLabels" -}}
app.kubernetes.io/name: nacho
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{- /* Labels of a component's resources: (dict "root" . "component" "api") */}}
{{- define "nacho.componentLabels" -}}
{{ include "nacho.selectorLabels" . }}
{{ include "nacho.commonLabels" .root }}
{{- end }}

{{- /*
Labels of a component's pods: those of the component, which win, then the component's own podLabels, then the
podLabels for every pod. (dict "root" . "component" "api" "values" .Values.api); without values only the latter.
*/}}
{{- define "nacho.podLabels" -}}
{{- $own := dict }}
{{- with .values }}
{{- $own = .podLabels | default dict }}
{{- end }}
{{- $labels := include "nacho.componentLabels" . | fromYaml }}
{{- toYaml (merge $labels $own (.root.Values.podLabels | default dict)) }}
{{- end }}

{{- /*
Annotations of a component's pods: those the chart sets itself (extra), which win, then the component's own
podAnnotations, then the podAnnotations for every pod. Empty if there are none. (dict "root" . "values"
.Values.api "extra" (dict "checksum/config" …)); values and extra are optional.
*/}}
{{- define "nacho.podAnnotations" -}}
{{- $own := dict }}
{{- with .values }}
{{- $own = .podAnnotations | default dict }}
{{- end }}
{{- with merge (deepCopy (.extra | default dict)) $own (.root.Values.podAnnotations | default dict) }}
{{- toYaml . }}
{{- end }}
{{- end }}

{{- /*
What every pod of the chart gets from the values for existing clusters (docs/specification.md 7.6): its service
account, pull secrets, priority class, node selection, tolerations, affinity and spread across nodes.
(dict "root" . "component" "api" "values" .Values.api "affinity" <dict> "spread" <bool> "serviceAccount" <name>
"token" <bool>):
- values: the component's own settings (nodeSelector, tolerations, affinity, topologySpreadConstraints,
  priorityClassName) on top of those for every pod. Its nodeSelector wins key by key over the one for every pod,
  its tolerations come in addition, its priorityClassName replaces the one for every pod.
- affinity: what the chart sets itself (pods of a distributed setup on different nodes); a key of the
  component's affinity (nodeAffinity, podAffinity, podAntiAffinity) replaces the chart's under the same key.
- spread: the chart spreads the pods across nodes where possible, unless the component brings its own
  topologySpreadConstraints. A constraint without labelSelector selects the component's pods.
- serviceAccount: without it the chart's own, and its token stays out of the pod unless token is true.
Jobs pass no values and get only what applies to every pod.
*/}}
{{- define "nacho.podSpec" -}}
{{- $root := .root -}}
{{- $own := .values | default dict -}}
serviceAccountName: {{ .serviceAccount | default (include "nacho.serviceAccountName" $root) | quote }}
automountServiceAccountToken: {{ .token | default false }}
{{- with $root.Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with $own.priorityClassName | default $root.Values.priorityClassName }}
priorityClassName: {{ . | quote }}
{{- end }}
{{- with merge (deepCopy ($own.nodeSelector | default dict)) ($root.Values.nodeSelector | default dict) }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with concat ($root.Values.tolerations | default list) ($own.tolerations | default list) }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- $affinity := deepCopy (.affinity | default dict) }}
{{- range $key, $value := $own.affinity }}
{{- $_ := set $affinity $key $value }}
{{- end }}
{{- with $affinity }}
affinity:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- $spread := list }}
{{- if .component }}
{{- $selector := dict "matchLabels" (include "nacho.selectorLabels" (dict "root" $root "component" .component) | fromYaml) }}
{{- range $own.topologySpreadConstraints }}
{{- $constraint := deepCopy . }}
{{- if not (hasKey $constraint "labelSelector") }}
{{- $_ := set $constraint "labelSelector" $selector }}
{{- end }}
{{- $spread = append $spread $constraint }}
{{- end }}
{{- if and .spread (not $spread) }}
{{- $spread = list (dict "maxSkew" 1 "topologyKey" "kubernetes.io/hostname" "whenUnsatisfiable" "ScheduleAnyway" "labelSelector" $selector) }}
{{- end }}
{{- end }}
{{- with $spread }}
topologySpreadConstraints:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{- define "nacho.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{ .Values.serviceAccount.name | default (include "nacho.fullname" .) }}
{{- else -}}
{{ .Values.serviceAccount.name | default "default" }}
{{- end -}}
{{- end }}

{{- /*
An image reference, with imageRegistry in place of its registry if that is set: (dict "root" . "ref"
"docker.io/rustfs/rustfs:1.0.7"). The first part of the path counts as registry if it contains a dot or a colon or
is localhost, as Docker reads it.
*/}}
{{- define "nacho.image" -}}
{{- $ref := .ref -}}
{{- with .root.Values.imageRegistry -}}
{{- $parts := splitList "/" $ref -}}
{{- $first := first $parts -}}
{{- if and (gt (len $parts) 1) (or (contains "." $first) (contains ":" $first) (eq $first "localhost")) -}}
{{- $ref = join "/" (rest $parts) -}}
{{- end -}}
{{- $ref = printf "%s/%s" (trimSuffix "/" .) $ref -}}
{{- end -}}
{{- $ref -}}
{{- end }}

{{- /*
The chart's own image of a component, by tag and digest (files/image-values.yaml): (dict "root" . "name" "rclone").
*/}}
{{- define "nacho.defaultImage" -}}
{{- $images := .root.Files.Get "files/image-values.yaml" | fromYaml -}}
{{- get (get $images .name) "image" | required (printf "files/image-values.yaml names no image for %s" .name) -}}
{{- end }}

{{- /*
The image of a component under image, with repository, tag and digest: (dict "root" . "name" "rclone"). What the values
leave empty comes from the chart's own image. Its digest belongs to its repository and tag: once the values name another
of either, it would pull the old image under the new name, so then only a digest of the values counts.
*/}}
{{- define "nacho.imageOf" -}}
{{- $image := index .root.Values.image .name -}}
{{- $default := splitList "@" (include "nacho.defaultImage" .) -}}
{{- $repository := $image.repository | default (regexReplaceAll ":[^:/]+$" (first $default) "") -}}
{{- $tag := $image.tag | default (regexFind "[^:/]+$" (first $default)) -}}
{{- $ref := printf "%s:%s" $repository $tag -}}
{{- $digest := $image.digest -}}
{{- if not (or $image.repository $image.tag $image.digest) -}}
{{- $digest = last $default -}}
{{- end -}}
{{- with $digest -}}
{{- $ref = printf "%s@%s" $ref . -}}
{{- end -}}
{{- include "nacho.image" (dict "root" .root "ref" $ref) -}}
{{- end }}

{{- define "nacho.postgresImage" -}}
{{- $ref := .Values.image.postgres | default (include "nacho.defaultImage" (dict "root" . "name" "postgres")) -}}
{{- include "nacho.image" (dict "root" . "ref" $ref) -}}
{{- end }}

{{- /*
The tag of the server's image is the version of the chart, unless the values name one.
*/}}
{{- define "nacho.serverImage" -}}
{{- $image := .Values.image.server -}}
{{- $ref := printf "%s:%s" $image.repository ($image.tag | default .Chart.AppVersion) -}}
{{- with $image.digest -}}
{{- $ref = printf "%s@%s" $ref . -}}
{{- end -}}
{{- include "nacho.image" (dict "root" . "ref" $ref) -}}
{{- end }}

{{- /*
Fails with a clear message if the cluster lacks an API the chart needs for what is switched on:
(dict "root" . "api" "postgresql.cnpg.io/v1/Cluster" "for" "postgres.enabled" "install" "the CloudNativePG
operator"). checkAPIs=false skips it where the chart is rendered without a cluster (helm lint); ArgoCD and
helm install pass the cluster's APIs.
*/}}
{{- define "nacho.requireAPI" -}}
{{- if and .root.Values.checkAPIs (not (.root.Capabilities.APIVersions.Has .api)) -}}
{{- fail (printf "%s needs %s, but the cluster does not offer %s. Install it or switch the setting off (docs/specification.md 7.1)." .for .install .api) -}}
{{- end -}}
{{- end }}

{{/*
Public origin of a host name as a browser sends it, that is, without the default port:
(dict "root" . "host" .Values.hosts.app)
*/}}
{{- define "nacho.origin" -}}
{{- $port := toString .root.Values.publicPort -}}
https://{{ .host | lower }}{{ if and $port (ne $port "443") }}:{{ $port }}{{ end }}
{{- end }}

{{- define "nacho.dbHost" -}}
{{- if .Values.postgres.enabled -}}
{{ include "nacho.fullname" . }}-postgres-rw
{{- else -}}
{{ required "postgres.external.host is missing (postgres.enabled=false)" .Values.postgres.external.host }}
{{- end -}}
{{- end }}

{{/* How api and worker reach the object storage. */}}
{{- define "nacho.objectStoreEndpoint" -}}
{{- if .Values.objectStore.enabled -}}
http://{{ include "nacho.fullname" . }}-object-store:9000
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

{{- /*
The settings of PostgreSQL. The copy of the restore check has them as well: PostgreSQL replays the WAL of a cluster only
with at least as many connections as that cluster had.
*/}}
{{- define "nacho.postgresParameters" -}}
postgresql:
  parameters:
    max_connections: {{ .Values.postgres.maxConnections | quote }}
{{- end }}

{{- /* Where worker reaches clamd; empty without a virus scan. */}}
{{- define "nacho.clamdAddress" -}}
{{- if .Values.clamav.enabled -}}
{{ include "nacho.fullname" . }}-clamd:3310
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

{{- /* The Traefik middleware with the limit per IP address before sign-in (templates/routes.yaml). */}}
{{- define "nacho.signInLimitName" -}}
{{ include "nacho.fullname" . }}-sign-in-limit
{{- end }}

{{- /*
Whether the route of the file host adds X-Content-Type-Options: nosniff, which RustFS does not send (templates/routes.yaml).
It does wherever the values say that Traefik is there: signInRateLimit needs it too. "true" or empty.
*/}}
{{- define "nacho.fileHostNosniff" -}}
{{- if and .Values.objectStore.enabled (or .Values.signInRateLimit.enabled .Values.fileHost.nosniff) }}true{{ end }}
{{- end }}

{{- /* The Traefik middleware with that header, for Ingresses. */}}
{{- define "nacho.fileHostHeadersName" -}}
{{ include "nacho.fullname" . }}-file-headers
{{- end }}

{{- /*
The annotations of an Ingress with a middleware of the chart: the given ones (templates/routes.yaml) and the middleware.
If they already name middlewares, the chart's comes after them: a middleware before it that, for example, corrects the
sender's address thus also takes effect for the limit per IP address.
(dict "root" . "annotations" <dict> "middleware" <name>)
*/}}
{{- define "nacho.middlewareAnnotations" -}}
{{- $annotations := deepCopy (.annotations | default dict) }}
{{- $key := "traefik.ingress.kubernetes.io/router.middlewares" }}
{{- $middlewares := list }}
{{- with get $annotations $key }}
{{- $middlewares = append $middlewares . }}
{{- end }}
{{- $middlewares = append $middlewares (printf "%s-%s@kubernetescrd" .root.Release.Namespace .middleware) }}
{{- $_ := set $annotations $key (join "," $middlewares) }}
{{- toYaml $annotations }}
{{- end }}

{{- /*
An object store with RustFS: StatefulSet with one volume per pod and its Service, for files and for backups.
With replicas of 4 or more, the pods form a distributed setup that spreads every object across all of them with
erasure coding (docs/specification.md 10, question 2); they find each other through a headless Service. serviceName
and podManagementPolicy cannot be changed on a StatefulSet, and a single drive does not become a distributed setup:
a single pod therefore keeps the shape it had before the distributed setup.
Kubernetes and Helm leave the volumes when the StatefulSet goes. ArgoCD does not where it tracks by the label
app.kubernetes.io/instance: Kubernetes copies the labels of the selector to every claim, and without the StatefulSet
ArgoCD takes the claims for resources of the application that are no longer wanted. The annotation keeps them
(docs/specification.md 7.1). volumeClaimTemplates cannot be changed either: a StatefulSet from before the annotation goes
on without it where lookup sees it, that is, with Helm.
(dict "root" . "component" "object-store" "secret" <Secret with accessKey and secretKey> "values" <storage,
resources, replicas and the pod settings of nacho.podSpec> "affinity" <affinity of the pod or nothing>)
*/}}
{{- define "nacho.rustfs" -}}
{{- $root := .root }}
{{- $name := printf "%s-%s" (include "nacho.fullname" $root) .component }}
{{- $replicas := int (.values.replicas | default 1) }}
{{- if or (lt $replicas 1) (and (gt $replicas 1) (lt $replicas 4)) (gt $replicas 16) }}
{{- fail (printf "%s: replicas is 1 or 4 to 16; RustFS forms a distributed setup only from four pods on" .component) }}
{{- end }}
{{- $annotated := true }}
{{- range dig "spec" "volumeClaimTemplates" list (lookup "apps/v1" "StatefulSet" $root.Release.Namespace $name) }}
{{- $annotated = hasKey (.metadata.annotations | default dict) "argocd.argoproj.io/sync-options" }}
{{- end }}
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: {{ $name }}
  labels:
    {{- include "nacho.componentLabels" (dict "root" $root "component" .component) | nindent 4 }}
spec:
  replicas: {{ $replicas }}
  {{- if gt $replicas 1 }}
  serviceName: {{ $name }}-peers
  # A pod only becomes ready once it reaches the others: started one after the other, none would come up.
  podManagementPolicy: Parallel
  {{- else }}
  serviceName: {{ $name }}
  {{- end }}
  selector:
    matchLabels:
      {{- include "nacho.selectorLabels" (dict "root" $root "component" .component) | nindent 6 }}
  template:
    metadata:
      labels:
        {{- include "nacho.podLabels" (dict "root" $root "component" .component "values" .values) | nindent 8 }}
      {{- with include "nacho.podAnnotations" (dict "root" $root "values" .values) }}
      annotations:
        {{- . | nindent 8 }}
      {{- end }}
    spec:
      {{- include "nacho.podSpec" (dict "root" $root "component" .component "values" .values "affinity" .affinity) | nindent 6 }}
      securityContext:
        {{- include "nacho.podSecurityContext" $root | nindent 8 }}
        # The image's user; the volume belongs to its group.
        runAsUser: 10001
        runAsGroup: 10001
        fsGroup: 10001
      containers:
        - name: rustfs
          image: {{ include "nacho.imageOf" (dict "root" $root "name" "objectStore") | quote }}
          ports:
            - name: s3
              containerPort: 9000
          env:
            - name: RUSTFS_VOLUMES
              {{- if gt $replicas 1 }}
              value: "http://{{ $name }}-{0...{{ sub $replicas 1 }}}.{{ $name }}-peers.{{ $root.Release.Namespace }}.svc:9000/data"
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
        {{- if $annotated }}
        annotations:
          {{- include "nacho.argoKeepAnnotation" $root | nindent 10 }}
        {{- end }}
      spec:
        accessModes: [ReadWriteOnce]
        {{- with .values.storage.storageClass }}
        storageClassName: {{ . | quote }}
        {{- end }}
        resources:
          requests:
            storage: {{ .values.storage.size }}
---
apiVersion: v1
kind: Service
metadata:
  name: {{ $name }}
  labels:
    {{- include "nacho.componentLabels" (dict "root" $root "component" .component) | nindent 4 }}
spec:
  selector:
    {{- include "nacho.selectorLabels" (dict "root" $root "component" .component) | nindent 4 }}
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
  name: {{ $name }}-peers
  labels:
    {{- include "nacho.componentLabels" (dict "root" $root "component" .component) | nindent 4 }}
spec:
  clusterIP: None
  publishNotReadyAddresses: true
  selector:
    {{- include "nacho.selectorLabels" (dict "root" $root "component" .component) | nindent 4 }}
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
  name: {{ $name }}
  labels:
    {{- include "nacho.componentLabels" (dict "root" $root "component" .component) | nindent 4 }}
spec:
  maxUnavailable: 1
  selector:
    matchLabels:
      {{- include "nacho.selectorLabels" (dict "root" $root "component" .component) | nindent 6 }}
{{- end }}
{{- end }}

{{/* How the backups reach their object storage. */}}
{{- define "nacho.backupStoreEndpoint" -}}
{{- if .Values.backup.store.enabled -}}
http://{{ include "nacho.fullname" . }}-backup-store:9000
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

{{- /*
The names of the Secrets from `secrets`, as YAML: each the value, or <prefix>-<suffix> if it is empty (nats:
nacho.natsSecret). Templates read them with `$secrets := include "nacho.secrets" . | fromYaml`.
*/}}
{{- define "nacho.secrets" -}}
{{- $prefix := include "nacho.fullname" . -}}
{{- $suffixes := dict "app" "app" "dbApp" "db-app" "dbMigrate" "db-migrate" "objectStore" "object-store" "backupStore" "backup-store" "backupOffsite" "backup-offsite" "smtp" "smtp" "push" "push" "captcha" "captcha" "identityProviders" "identity-providers" "calls" "calls" "opensearch" "opensearch" -}}
{{- range $key, $suffix := $suffixes }}
{{ $key }}: {{ get $.Values.secrets $key | default (printf "%s-%s" $prefix $suffix) | quote }}
{{- end }}
nats: {{ include "nacho.natsSecret" . | quote }}
{{- end }}

{{- /* registration.domains in lower case, comma-separated, for api and worker. */}}
{{- define "nacho.registrationDomains" -}}
{{- $domains := list -}}
{{- range .Values.registration.domains -}}
{{- $domain := lower (trim .) -}}
{{- /* What api and worker accept (apps/server/internal/config): otherwise they would not start. */ -}}
{{- if or (gt (len $domain) 253) (not (regexMatch "^([a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?\\.)+[a-z]([-a-z0-9]{0,61}[a-z0-9])?$" $domain)) -}}
{{- fail (printf "registration.domains: %q is not a domain name such as example.com (ASCII, punycode for others)" .) -}}
{{- end -}}
{{- $domains = append $domains $domain -}}
{{- end -}}
{{- if not $domains -}}
{{- fail "registration.domains is empty, but registration.mode is domains" -}}
{{- end -}}
{{- /* The same domain in another spelling counts once. */ -}}
{{- join "," (uniq $domains) -}}
{{- end }}

{{- /*
Whether the installation has calls: the chart's media server (calls.enabled) or an existing one
(calls.external.publicURL), never both (docs/specification.md 5.15). "true" or empty.
*/}}
{{- define "nacho.calls" -}}
{{- if and .Values.calls.enabled .Values.calls.external.publicURL -}}
{{- fail "calls.enabled and calls.external.publicURL: the media server is either the chart's or an existing one" -}}
{{- end -}}
{{- if or .Values.calls.enabled .Values.calls.external.publicURL -}}
true
{{- end -}}
{{- end }}

{{- /* Where browsers reach the media server of calls: scheme and host, its signalling under /rtc. */}}
{{- define "nacho.callsPublicURL" -}}
{{- if .Values.calls.enabled -}}
{{ include "nacho.origin" (dict "root" . "host" .Values.hosts.calls) }}
{{- else -}}
{{ .Values.calls.external.publicURL | trimSuffix "/" }}
{{- end -}}
{{- end }}

{{- /* How api and worker reach the API of the media server: inside the cluster, past the Ingress. */}}
{{- define "nacho.callsAPIURL" -}}
{{- if .Values.calls.enabled -}}
http://{{ include "nacho.fullname" . }}-livekit:7880
{{- else -}}
{{ .Values.calls.external.apiURL | default .Values.calls.external.publicURL | trimSuffix "/" }}
{{- end -}}
{{- end }}

{{- /*
Whether messages are searched with OpenSearch beside PostgreSQL: the chart's (opensearch.enabled) or an existing one
(externalOpensearch.url), never both (docs/specification.md 5.11). "true" or empty.
*/}}
{{- define "nacho.searchEngine" -}}
{{- if and .Values.opensearch.enabled .Values.externalOpensearch.url -}}
{{- fail "opensearch.enabled and externalOpensearch.url: the search engine is either the chart's or an existing one" -}}
{{- end -}}
{{- if or .Values.opensearch.enabled .Values.externalOpensearch.url -}}
true
{{- end -}}
{{- end }}

{{- define "nacho.searchEngineURL" -}}
{{- if .Values.opensearch.enabled -}}
http://{{ include "nacho.fullname" . }}-opensearch:9200
{{- else -}}
{{- /* Here and not in the values schema, which would repeat the address with its password. */ -}}
{{- if contains "@" .Values.externalOpensearch.url -}}
{{- fail "externalOpensearch.url carries credentials: put them into the Secret secrets.opensearch" -}}
{{- end -}}
{{ .Values.externalOpensearch.url }}
{{- end -}}
{{- end }}

{{- /* The cluster's folder in the database bucket (backup.serverName), and that of a lost cluster (postgres.recovery). */}}
{{- define "nacho.backupServerName" -}}
{{ .Values.backup.serverName | default (printf "%s-postgres" (include "nacho.fullname" .)) }}
{{- end }}

{{- define "nacho.recoveryServerName" -}}
{{ .Values.postgres.recovery.serverName | default (printf "%s-postgres" (include "nacho.fullname" .)) }}
{{- end }}

{{- /*
What CloudNativePG passes on to the pods of a cluster from the values for existing clusters, those for every pod
and those under postgres, as nacho.podSpec combines them: priority class, node selection, tolerations, CloudNativePG's
affinity, spread, pod labels and annotations (inheritedMetadata reaches every object it creates for the cluster).
(dict "root" . "cluster" <name of the Cluster>): a constraint of the spread without labelSelector selects its pods.
*/}}
{{- define "nacho.postgresPodSettings" -}}
{{- $root := .root }}
{{- $own := $root.Values.postgres }}
{{- with $root.Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with $own.priorityClassName | default $root.Values.priorityClassName }}
priorityClassName: {{ . | quote }}
{{- end }}
{{- $affinity := deepCopy ($own.affinity | default dict) }}
{{- with merge (deepCopy ($own.nodeSelector | default dict)) ($root.Values.nodeSelector | default dict) }}
{{- $_ := set $affinity "nodeSelector" . }}
{{- end }}
{{- with concat ($root.Values.tolerations | default list) ($own.tolerations | default list) }}
{{- $_ := set $affinity "tolerations" . }}
{{- end }}
{{- with $affinity }}
affinity:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- $spread := list }}
{{- range $own.topologySpreadConstraints }}
{{- $constraint := deepCopy . }}
{{- if not (hasKey $constraint "labelSelector") }}
{{- $_ := set $constraint "labelSelector" (dict "matchLabels" (dict "cnpg.io/cluster" $.cluster)) }}
{{- end }}
{{- $spread = append $spread $constraint }}
{{- end }}
{{- with $spread }}
topologySpreadConstraints:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- $labels := merge (deepCopy ($own.podLabels | default dict)) ($root.Values.podLabels | default dict) }}
{{- $annotations := merge (deepCopy ($own.podAnnotations | default dict)) ($root.Values.podAnnotations | default dict) }}
{{- if or $labels $annotations }}
inheritedMetadata:
  {{- with $labels }}
  labels:
    {{- toYaml . | nindent 4 }}
  {{- end }}
  {{- with $annotations }}
  annotations:
    {{- toYaml . | nindent 4 }}
  {{- end }}
{{- end }}
{{- end }}

{{/*
The identity providers of the sign-in, presets included, as api reads them (NACHO_SIGN_IN_PROVIDERS): a JSON list.
Each entry carries secretKey, the field of its client secret in secrets.identityProviders, which api does not read.
*/}}
{{- define "nacho.signInProviders" -}}
{{- $list := list }}
{{- with .Values.signIn.google }}
{{- if .enabled }}
{{- $list = append $list (dict "id" "google" "name" "Google" "kind" "google" "clientId" (required "signIn.google.clientId is missing" .clientId) "emailTrusted" true "accounts" "registration" "secretKey" "googleClientSecret") }}
{{- end }}
{{- end }}
{{- with .Values.signIn.microsoft }}
{{- if .enabled }}
{{- $list = append $list (dict "id" "microsoft" "name" "Microsoft" "kind" "microsoft" "issuer" (printf "https://login.microsoftonline.com/%s/v2.0" .tenant) "clientId" (required "signIn.microsoft.clientId is missing" .clientId) "emailTrusted" false "accounts" "registration" "secretKey" "microsoftClientSecret") }}
{{- end }}
{{- end }}
{{- range .Values.signIn.providers }}
{{- $list = append $list (merge (dict "secretKey" .id) .) }}
{{- end }}
{{- toJson $list }}
{{- end }}

