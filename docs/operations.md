# Operations

How an installation of Nacho is set up, runs and is rebuilt after a loss: a self-hosted one as well as the hosted
service, which is one installation among them. What is built and why is in the [specification](specification.md); it
prevails in any contradiction. Everything here has been rehearsed only in the local cluster: no release has been
published yet, and there is no production environment yet.

In the commands, `kubectl` stands for the context of the environment and the namespace `nacho`, for example
`kubectl --context prod --namespace nacho`. The resource names are those of the release `nacho`. Under another release
name they begin with its prefix instead: the release name if it contains `nacho`, otherwise `<release>-nacho`, for
example `chat-nacho-api` for the release `chat` (specification 7.1).

## Getting a release

Every release publishes the following, all with the version of the release (specification 7.6):

| What | Where |
|---|---|
| Chart | `oci://ghcr.io/u-nik/nacho-chat/nacho`; its package is also attached to the release on GitHub, with `SHA256SUMS` |
| Image `server`, for `linux/amd64` and `linux/arm64` | `ghcr.io/u-nik/nacho-chat/server`; the chart uses the tag of its own version |
| Desktop client for macOS, Windows and Linux, unsigned for the systems until #148 | Attached to the release on GitHub: `Nacho_<version>_universal.dmg`, `Nacho_<version>_x64-setup.exe` and `Nacho_<version>_x64_en-US.msi` (not for a pre-release), and for x64 and arm64 an AppImage, a `.deb` and an `.rpm`, each with a signature bundle `.sigstore.json`; `SHA256SUMS` names them all (`apps/desktop/README.md`). `latest.json` and `Nacho_<version>_universal.app.tar.gz` are what installed apps read to update themselves, nothing to install from |

Everything is signed with cosign without a key of its own: the signature names the release workflow of the repository
for the tag of the release as its identity, and Sigstore's public transparency log records it. Before installing:

```sh
version=1.0.0
identity="https://github.com/u-nik/nacho-chat/.github/workflows/release.yml@refs/tags/v$version"
issuer=https://token.actions.githubusercontent.com
for artifact in server nacho; do
  cosign verify "ghcr.io/u-nik/nacho-chat/$artifact:$version" \
    --certificate-identity "$identity" --certificate-oidc-issuer "$issuer"
done
# Only for the files downloaded from the release on GitHub: the chart's package and the desktop client.
sha256sum --check --ignore-missing SHA256SUMS
for file in *.dmg *.exe *.msi *.AppImage *.deb *.rpm; do
  [ -e "$file" ] || continue
  cosign verify-blob "$file" --bundle "$file.sigstore.json" \
    --certificate-identity "$identity" --certificate-oidc-issuer "$issuer"
done
```

The desktop client updates itself from the releases of the repository on GitHub, not from your installation
(specification 3.16): it asks `github.com` for the latest published release, a minute after its start and every six
hours, and downloads the package from where GitHub sends it, under `githubusercontent.com`. Whoever turns on "Receive
pre-release versions" in the menu of the app has it ask there for the pre-release on offer as well, and gets a version
before its release. Nothing about the person or your installation goes along. Which version of the app somebody runs does not matter to the installation: the app shows
the web client your installation serves.

- An app installed from the `.dmg`, the `-setup.exe` or as an AppImage downloads a new version, checks its signature
  and installs it once the person agrees to a restart. Nothing turns this off.
- An app installed from the `.msi`, a `.deb` or an `.rpm` installs nothing by itself: it says that a new version exists
  and opens the page of the release. Whoever distributes the app to managed computers takes these packages and decides
  about the version. These apps name releases only and have no entry for pre-release versions.
- Where computers reach neither host, the app finds no update and says so only when asked. It does not read the
  system's proxy settings: behind a proxy it reaches neither.
- An app of a release from before the updates has no "Check for updates …" in its menu and is replaced by hand, once.

The chart installs from the registry directly, with Helm or as the source of an ArgoCD application (repository
`ghcr.io/u-nik/nacho-chat`, chart `nacho`). Its defaults are a minimal setup for a single node; a production
installation lays the production profile that comes with the chart under its own values (Values). ArgoCD names the
profile under `valueFiles` (`values-production.yaml`); Helm needs it from the unpacked chart:

```sh
helm pull oci://ghcr.io/u-nik/nacho-chat/nacho --version "$version" --untar
helm install nacho oci://ghcr.io/u-nik/nacho-chat/nacho --version "$version" --namespace nacho \
  --values nacho/values-production.yaml --values values.yaml
```

After the installation, Helm names the addresses, that the chart generates the missing Secrets (Secrets), and what the
values switch off that an installation would otherwise expect (routing, NetworkPolicies and whom they let in, backup,
virus scan, the limit before sign-in). Once every pod is ready, `helm test` checks the installation from inside the
cluster: `api` reports ready through its Service, on its internal port, once it reaches its database. If it does not
answer yet, it is asked again, up to 30 seconds after the test started.

```sh
helm test nacho --namespace nacho --logs
```

ArgoCD skips the test pod and keeps no Helm release, so `helm test` finds nothing there. Render the pod from the
chart version and values of the application, with its release name, and start it by hand. Without the cluster, Helm
knows neither its version nor its APIs: `--kube-version` passes the version, `checkAPIs=false` skips the check of the
APIs. A pod left over from an earlier run goes first; if the check fails, `wait` runs into its timeout and the log
says why.

```sh
kubectl --namespace nacho delete pod nacho-test --ignore-not-found
helm template nacho oci://ghcr.io/u-nik/nacho-chat/nacho --version "$version" --namespace nacho --values values.yaml \
  --kube-version "$(kubectl version --output json | jq -r .serverVersion.gitVersion)" --set checkAPIs=false \
  --show-only templates/tests/probe.yaml | kubectl --namespace nacho apply --filename -
kubectl --namespace nacho wait pod/nacho-test --for=jsonpath='{.status.phase}'=Succeeded --timeout=3m
kubectl --namespace nacho logs nacho-test
kubectl --namespace nacho delete pod nacho-test
```

Read the release notes of every release between the installed one and the target before an upgrade (Upgrades).

## What the cluster must provide

The chart creates only the application and its data stores (specification 7.1). The following must exist beforehand.
The minimal defaults need only a StorageClass, an Ingress controller with a default IngressClass, CloudNativePG
without the plugin, an SMTP server and the Secret with its login (Secrets: the chart generates the others); the rows
marked "production profile" apply with it, the others where the environment's values switch them on.

| Component | What for | Locally with |
|---|---|---|
| At least four nodes, with the production profile | The two instances of PostgreSQL are on different nodes. The backup storage is on neither of them and not next to the single pod of the file storage (`backup.store.separateNodes: required`); it may sit next to a pod of a distributed setup. The pods of a distributed setup are on different nodes (`objectStore.replicas: 4`, `objectStore.separateNodes: required`). With fewer nodes, a pod stays `Pending`, in the worst case the backup storage, and with it the WAL archive | one node, `preferred` |
| StorageClass with replicated volumes | Database, files, backup (7.3). A distributed setup for the files carries its own redundancy and makes do with volumes that live only on their node (`objectStore.storage.storageClass`) | local-path |
| Network plugin that enforces NetworkPolicies | `networkPolicies` (7.1, production profile); without it they have no effect | kindnet |
| An Ingress controller or a Gateway API implementation, preferably Traefik | Routing (`ingress` or `gateway`, 7.1): WebSockets stay open, uploads of up to 100 MiB need a read timeout of at least 15 minutes (5.10), and so do the exports of a Slack workspace of up to 1 GiB (3.34): over a line that sends less than 10 Mbit/s, the largest of them need more. Traefik also provides the limit per IP address before sign-in (production profile); with any other, switch it off (`signInRateLimit.enabled: false`) and set it up there, with Ingresses for example through `ingress.signInAnnotations` (Existing clusters), and Traefik adds a header to the answers of the file host (`fileHost.nosniff`, Existing clusters). Whether it sees the addresses of the browsers decides `api.trustedProxies` (The brake per IP address). With Traefik, the chart routes TURN over TLS of calls itself (`calls.turn.route`, Calls) | Traefik, chart 43.0.1 |
| A load balancer that passes UDP and TCP on one address, with `calls.enabled` | The media of calls: UDP 7882 and TCP 7881 from the internet to the media server, on the same port numbers (Calls). Without one, the media goes only through TURN over TLS on 443 (`calls.media.service.type: ClusterIP`) | nothing: only TURN |
| cert-manager, with the production profile | The Barman Cloud plugin for the backup needs it; certificates for the hostnames, where the environment takes them from it | v1.21.3 |
| CloudNativePG in the namespace `cnpg-system`, with the Barman Cloud plugin for the backup (production profile) | Database and its backup, only with `postgres.enabled` | chart 0.29.2, plugin 0.9.0 |
| An S3 service at another provider or location, with versioning switched on, with `backup.offsite.enabled` | The copy of the backup outside the cluster (7.4; The target outside the cluster) | a bucket in the backup storage, without versioning |
| External Secrets with a ClusterSecretStore for OpenBao, optional | All Secrets (Secrets); otherwise the chart's job generates those that need only random values, and the others are created another way before the installation | `dev/manifests/secrets.yaml` with fixed development values |
| Prometheus Operator, kube-state-metrics, Alertmanager, Grafana with the sidecar for dashboards | `observability` (4.4), for example kube-prometheus-stack in the namespace `monitoring` | nothing |
| metrics-server and prometheus-adapter | Autoscaling by CPU, connections and backlog (7.1) | nothing |
| Tempo or an OpenTelemetry Collector with OTLP over HTTP | `observability.traces` (4.4) | nothing |

Before installing, the chart checks that the cluster offers the APIs of what the values switch on (`checkAPIs`) and
names what is missing; its values schema rejects unknown keys and contradicting settings. Rendered without a cluster
(`helm template`), it needs the APIs passed with `--api-versions` or `checkAPIs: false`; ArgoCD passes those of the
target cluster.

The namespace carries Pod Security "restricted"; it is created by whoever sets up the cluster, not by the chart:

```sh
kubectl create namespace nacho
kubectl label namespace nacho pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/warn=restricted
```

The certificates are issued by cert-manager, one Certificate per hostname in the namespace. The Ingresses give only the
name of the Secret (`ingress.tlsSecrets`); a cert-manager annotation on the Ingress does not fit, because several
Ingresses share one hostname:

```yaml
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: nacho-app-tls
  namespace: nacho
spec:
  secretName: nacho-app-tls
  dnsNames: [app.nacho.example]
  issuerRef: { kind: ClusterIssuer, name: letsencrypt }
```

Likewise `nacho-files-tls`; `extraObjects` can carry both in the values (Existing clusters).
With calls, one more for `hosts.calls` (`ingress.tlsSecrets.calls`) and one for `hosts.turn`, whose Secret goes to
`calls.turn.tlsSecret`: TURN has no Ingress (Calls).
If the issuer validates via HTTP-01, cert-manager creates a solver for
it in the namespace; the NetworkPolicy `nacho-acme-http01-solver` lets the Ingress controller reach it, and the default
deny keeps everything else away. With Gateway API, the certificates belong to the listeners of the Gateway instead.

For autoscaling by connections and backlog, prometheus-adapter needs two rules (in the values of its chart). The backlog
is a number per namespace, not per pod: every `worker` pod counts the whole queue, hence the highest value per queue and
then the sum (7.1).

```yaml
rules:
  custom:
    - seriesQuery: 'nacho_realtime_connections{namespace!="",pod!=""}'
      resources:
        overrides:
          namespace: { resource: namespace }
          pod: { resource: pod }
      metricsQuery: 'sum by (<<.GroupBy>>) (<<.Series>>{<<.LabelMatchers>>})'
  external:
    - seriesQuery: 'nacho_jobs_waiting{namespace!=""}'
      resources:
        overrides:
          namespace: { resource: namespace }
      metricsQuery: 'sum by (namespace) (max by (namespace, queue) (<<.Series>>{<<.LabelMatchers>>}))'
```

Without the adapter, `autoscaling.realtime.targetConnections` and `autoscaling.worker.targetWaitingJobs` stay at 0; the
roles then scale only by CPU. A `realtime` pod holds at most `realtime.maxConnections` connections (5000) and rejects
further ones; without the connection metric, `autoscaling.realtime.minReplicas` must therefore suffice for all browsers
that are open at the same time.

## Tested combinations

Before a release, whoever cuts it installs the chart in kind clusters (`task test:install:…`) and runs the check of the
NetworkPolicies and the browser tests against each, except the minimal defaults, which have neither (specification
7.5), apart from the two tests around uninstalling; CI runs only the minimal defaults and the bundled installation. A
version tag publishes nothing from a commit on which one of them failed.

| Installation | Kubernetes | Outside the chart | Browser tests |
|---|---|---|---|
| Everything bundled, with the production profile | The oldest and the newest supported version (`KUBERNETES_VERSIONS` in `Taskfile.yml`) | SMTP (Mailpit) | All |
| The minimal defaults (`dev/values.local.yaml` over the defaults, without the profile), with the Secrets from the chart's job | The newest | SMTP (Mailpit) | None; every pod ready and `helm test` |
| Every data store outside the chart (`tests/chart/external.yaml`) | The newest | PostgreSQL 17 with TLS, NATS with JetStream on three nodes, with TLS and a user, an S3 service (RustFS) for files and one for backups, `clamd`, in a namespace of their own | Sign-in, a message between two people, upload with scan and thumbnail, search, export |
| Keycloak as the only identity provider (`tests/chart/install/keycloak-provider.yaml`: the password off, Keycloak trusted with `accounts: all` and `followSession`) | The newest | Keycloak from the official image, in a namespace of its own (`sso`) and under a path prefix | The sign-in leads straight to Keycloak and a new person arrives with the name Keycloak knows, the settings offer no password; signing out ends the session at Keycloak, and Keycloak's end ends it in Nacho |
| The minimal defaults with the backup in the cluster (`task test:install:reinstall`), uninstalled and installed again | The newest | SMTP (Mailpit) | An account, a message and a file from before `helm uninstall` are there after the new installation; the restore check with the backup from before |

Every one of them runs calls with the chart's media server (`dev/values.local.yaml`). kind passes no UDP to the laptop,
so the browser reaches the media only through TURN over TLS, as behind a firewall that lets only HTTPS through;
`dev/scripts/turn-port.sh` forwards the laptop's port 443 to Traefik for it, the port LiveKit names for TURN. Where
something else holds that port, the script warns, and calls in the local browser connect without sound and picture.

What these sets of values switch on and kind lacks (Gateway API, a registry mirror, node pools and a priority class,
External Secrets, the Prometheus operator, a load balancer for the media of calls and an existing LiveKit,
`tests/chart/calls.yaml` and `tests/chart/calls-external.yaml`) is rendered and validated against the Kubernetes API,
not installed; so are an organization that signs in only through its own identity provider, with Gateway API
(`tests/chart/organization.yaml`), and the extension points for existing clusters (`tests/chart/extensions.yaml`), and
`task check` checks what they render to (`dev/scripts/chart-extensions.sh`). Every installation also runs `helm test`
(`task test:chart`). Locally, with the local cluster stopped: `task test:install:minimal`, `task test:install:oldest`,
`task test:install:external`, `task test:install:keycloak` and `task test:install:reinstall`, each in a kind cluster of
its own.

## Existing clusters

The chart fits into a cluster that runs other things as well (specification 7.6). What it offers for that:

- Names from the release (above), or a fixed prefix with `fullnameOverride`. Several installations in one cluster
  each get a namespace, hostnames and Secrets of their own. With the dashboard switched on, they also need different
  prefixes: Grafana knows the dashboard by an ID derived from the prefix.
- For every pod of the chart: `nodeSelector`, `tolerations`, `priorityClassName`, `podAnnotations`, `podLabels` and
  `imagePullSecrets`. The PostgreSQL instances take them over; NATS takes its own under `nats.podTemplate` and
  `nats.global.image.pullSecretNames`. `commonLabels` go on every resource of the chart, not under the prefixes
  `app.kubernetes.io/` and `helm.sh/`.
- Per component that runs all the time (`api`, `realtime`, `worker`, `clamav`, `objectStore`, `backup.store`,
  `postgres`, `calls`), on top of those for every pod: `nodeSelector` (wins key by key), `tolerations` (in
  addition), `priorityClassName` (replaces), `podAnnotations` and `podLabels` (win key by key; the chart's own labels
  win over both), `affinity` and `topologySpreadConstraints`. A key of `affinity` (`nodeAffinity`, `podAffinity`,
  `podAntiAffinity`) replaces only what the chart sets under the same key, such as the separation of the pods of a
  distributed setup; for `postgres` it is CloudNativePG's affinity, for example `podAntiAffinityType: required` to keep
  the instances on different nodes. `topologySpreadConstraints` replace the chart's spread across nodes (an empty list
  keeps it); a constraint without `labelSelector` selects the component's pods. Jobs get only the settings for every
  pod.

  ```yaml
  nodeSelector: { node.example.com/pool: apps }
  clamav:
    nodeSelector: { node.example.com/pool: large }   # clamd on the large nodes
  postgres:
    nodeSelector: { node.example.com/pool: db }
    tolerations:
      - { key: node.example.com/db, operator: Exists, effect: NoSchedule }
    affinity: { podAntiAffinityType: required }
  ```
- `api`, `realtime` and `worker` also take what their pods need in addition: `extraEnv` and
  `extraEnvFrom` for the main container (not for what the chart sets itself, which its values configure; `api`'s also
  go to the pod of `helm test`, without api's volumes and containers),
  `extraVolumes` and `extraVolumeMounts`, `extraContainers`, and `extraInitContainers`, which run before the chart's
  own. A sidecar started as an init container with `restartPolicy: Always` therefore already runs when the roles
  migrate the database, for example a proxy to a managed PostgreSQL:

  ```yaml
  api:
    extraInitContainers:
      - name: db-proxy
        image: registry.example.com/db-proxy:2.0.0
        restartPolicy: Always
        args: ["--port=5432", "project:region:instance"]
  ```

  The same for `realtime` and `worker`, whose pods migrate as well; `postgres.external.host` then names `127.0.0.1`,
  and `postgres.sslmode` what the proxy expects.
  `api` and `realtime` also take `serviceAnnotations`.
- Annotations of the Ingresses: `ingress.annotations` on every one, `ingress.hostAnnotations.app`, `.files` and
  `.calls` on those of a host name, for example a request size of 1 GiB (exports of a Slack workspace; files have at
  most 100 MB) and a longer timeout only for files, and `ingress.signInAnnotations` on what is reachable before sign-in
  (the application's `/auth/` and `/hooks/`, and the routes for errors of the web client). With a controller other than
  Traefik, that is the place for its limit per IP address (`signInRateLimit.enabled: false`).
- The file host should answer with `X-Content-Type-Options: nosniff`, so that a browser takes a picture, audio or video
  for nothing else than what Nacho recognized (specification 4.2, 5.10). The chart's object storage does not send it, so
  the chart adds it on the way: through a Traefik middleware with Ingresses, through the filter
  `ResponseHeaderModifier` with Gateway API. It does so where `signInRateLimit.enabled` is on, and otherwise with
  `fileHost.nosniff: true`: for Traefik without that limit, and for another Gateway API implementation that supports the
  filter. With another Ingress controller, add the header there, for ingress-nginx for example through
  `ingress.hostAnnotations.files`. Any answer of the file host shows it, also a refusal: `curl -sI
  https://files.nacho.example/nacho/`, with the name of the bucket (`objectStore.bucket`) at the end.
- `extraObjects`: further manifests deployed with the chart, as maps or strings, rendered with `tpl`, for example the
  certificates above:

  ```yaml
  extraObjects:
    - apiVersion: cert-manager.io/v1
      kind: Certificate
      metadata: { name: '{{ include "nacho.fullname" . }}-app-tls' }
      spec:
        secretName: '{{ include "nacho.fullname" . }}-app-tls'
        dnsNames: ['{{ .Values.hosts.app }}']
        issuerRef: { kind: ClusterIssuer, name: letsencrypt }
  ```
- A `digest` per image (`image.server.digest` and so on; `image.postgres` takes `@sha256:…` in its reference): the
  runtime pulls exactly the image whose signature was verified. For every image but the server's and those of NATS, the
  chart brings tag and digest itself (`files/image-values.yaml` in the chart). Another `repository` or `tag` goes without
  the chart's digest, so set the one that belongs to it as well.
- `serviceAccount`: one account for all pods of the chart, with annotations for example for a cloud identity, its token
  not mounted. The restore check keeps its own, with the right to create its copy, and so does the job that generates
  Secrets, with the right to create them (`secrets.generate`, Secrets).
- `imageRegistry`: a mirror replaces the registry of every image of the chart (`ghcr.io`, `docker.io`, `quay.io`), for
  example `registry.example.com/mirror` turns `docker.io/rustfs/rustfs` into `registry.example.com/mirror/rustfs/rustfs`.
  NATS takes its own (`nats.global.image.registry`). The digests stay, so the mirror has to hold the images unchanged: a
  registry that fetches them itself does, and so does a copy with every platform (`crane copy`, `skopeo copy --all`,
  `docker buildx imagetools create`). `docker pull` and `docker push` leave only one platform, with another digest, and
  the pods then stay at `ImagePullBackOff`. For such a mirror, name the tags (`image.rclone.tag` and so on,
  `image.postgres` without `@sha256:…`), which drops the digests. What the chart asks for with an installation's values:

  ```sh
  helm template nacho oci://ghcr.io/u-nik/nacho-chat/nacho --version <version> --set checkAPIs=false \
    --values values.yaml | grep -oE 'image(Name)?: .*' | sort -u
  ```
- Routing through Gateway API instead of Ingress. The Gateway exists beforehand, accepts routes from the namespace
  (`allowedRoutes`) and terminates TLS for the two hostnames, with calls also for `hosts.calls` (TURN under
  `hosts.turn` takes a route of its own, Calls); the NetworkPolicies let its proxy in:

  ```yaml
  ingress:
    enabled: false
  gateway:
    enabled: true
    parentRefs:
      - { name: public, namespace: gateway-system, sectionName: https }
  networkPolicies:
    ingressController:
      namespaceSelector:
        matchLabels: { kubernetes.io/metadata.name: gateway-system }
  ```

  With Traefik as the implementation, the limit before sign-in works as with Ingress, as a filter of the routes;
  otherwise set `signInRateLimit.enabled: false`.
- `networkPolicies`: where the Ingress controller or the Gateway's proxy, Prometheus and the CloudNativePG operator run.
  The default rule closes every pod in the namespace, not only those of Nacho.
- Whoever installs or upgrades with Helm needs the right to list the `Cluster` resources of CloudNativePG in the
  namespace and to read its StatefulSets: the chart looks at both first (Uninstalling, Upgrades).

## External data stores

Every data store of the chart can be replaced by a service outside it (specification 7.1, 7.6). Whoever does that
backs it up there; the chart's backup covers only what it runs itself.

- PostgreSQL (`postgres.enabled: false`, `postgres.external`): at least version 17 with UTF-8 and ICU, tested with 17 and 18.
  The database `nacho` belongs to the login `nacho_migrate`, which the migrations use; the roles sign in as `nacho_app`,
  which may not be a superuser, bypass row-level security or be a member of `nacho_migrate` (7.4). The passwords are
  those of the Secrets `nacho-db-migrate` and `nacho-db-app`. As an administrator of the server:

  ```sql
  create role nacho_migrate login password '…';
  create role nacho_app login password '…';
  create database nacho owner nacho_migrate encoding 'UTF8' template template0;
  ```

  It needs enough connections for every pod ("Database connections" below); the chart cannot check that here. A pooler
  in between, such as PgBouncer, has to run in session mode, because `worker` listens for new jobs, and has to pass on
  the settings a connection starts with: `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout`.
  PgBouncer refuses such a connection by default (what follows is from its documentation, not tested with Nacho):

  - From version 1.26 on, list the three in its `track_extra_parameters`. Every role and the migration keep their limits.
  - Before that, only `ignore_startup_parameters` is left, which drops them. Set limits for the login `nacho_app` in the
    database instead (`alter role nacho_app set statement_timeout = …`). All roles share it, so take the values of
    `worker`; `api` then waits longer for a lock than a browser waits for its answer. Set none for `nacho_migrate`, or
    pods that start together fail while one of them migrates. A migration then waits for a table in use without a limit,
    with the requests that need the table behind it: upgrade at a quiet time.

  With an external PostgreSQL, the chart backs up only the files (with
  `backup.enabled`, as in the production profile); database backup, point-in-time restore and its rehearsal are up to
  the service.
- Object storage for files (`objectStore.enabled: false`, `objectStore.external`): any S3 service that addresses buckets
  by path, supports conditional writes and lists every write at once, as AWS S3 does; create the bucket and allow the
  application's origin `PUT` with the headers `content-type` and `if-none-match` in its CORS rules (7.1). Whoever may
  write to the bucket can serve scripts on the application's origin through `web/` (specification 4.2): give its key to
  Nacho alone. For the same reason, `objectStore.external.endpoint` is `https` unless the service runs in the same
  cluster: whoever can change what `api` reads from it on the way could serve such a script as well. The chart accepts
  `http`, for a service in the cluster. If browsers reach the service under a hostname of its own, past the routes of
  the chart, have it send `X-Content-Type-Options: nosniff` or put something in front that does (`fileHost.nosniff`
  above): the chart has no place to add it there.

  Watch how full it gets: no metric of Nacho or of the cluster shows it. Set an alert at the service on the size of the
  bucket (AWS S3: `BucketSizeBytes` in CloudWatch, once a day), on the quota of the bucket if it has one, and on the free
  space of the disks if you run the service yourself; 80% leaves time to act. How much the Spaces can need at most is
  under "Sizing". When nothing more fits, uploads fail in the browser ("The storage did not accept the file") and
  thumbnails are missing, while everything that is there stays readable. Room comes from more storage, not from deleting
  files: their objects stay for another 30 days, and removing them by hand breaks the restore (specification 7.4).
- Backup storage (`backup.store.enabled: false`, `backup.store.external`): create the two buckets `backup.store`
  names there. A restore of the files brings `web/` back with them, so the same holds for its key: Nacho's alone.
- NATS (`nats.enabled: false`, `externalNats`): with JetStream in memory, and its number of nodes in
  `externalNats.replicas`. Messages go over it in full, and whoever may publish there can send events in anybody's name:
  let nobody but Nacho use its subjects.

  - `externalNats.auth` says what the roles sign in with, from the Secret `nacho-nats` (`secrets.nats`): `password`
    (`username`, `password`), `credentials` (a credentials file of NATS, `.creds`, in the field `credentials`) or, by
    default, `none`. The address in `externalNats.url` never holds credentials; the chart refuses it.
  - With `tls://nats.example:4222`, the roles connect only over TLS and check the certificate against the public
    authorities and those in `extraCA`. `nats://` sends the password in the clear, unless NATS itself demands TLS: only
    for a NATS in the same cluster.
  - Its user needs to publish and subscribe to `evt.>`, `acct.*`, `typ.>`, `pres.*`, `sess.*.ended` and `tok.*.ended`;
    for the store of presence also to publish to `$JS.API.INFO`, `$JS.API.STREAM.INFO.KV_presence`,
    `$JS.API.STREAM.CREATE.KV_presence`, `$JS.API.STREAM.UPDATE.KV_presence`, `$JS.API.DIRECT.GET.KV_presence.>` and
    `$KV.presence.>`, and to subscribe to `_INBOX.>`. That is what the bundled NATS allows.
  - To make a NATS in use ask for credentials without a pause, set `externalNats.auth` first: a NATS without users takes
    a connection with credentials as well. Once the roles have been rolled out, let NATS ask for them.
- ClamAV (`clamav.enabled: false`, `clamav.external.address`): a `clamd` with the settings of `files/clamd.conf`. Without
  an address, every file shows as "not scanned", and an image as a file to download instead of a picture unless
  `unscannedThumbnails.enabled` says otherwise (Images nobody scanned, below).

## Database connections

Every pod of a role keeps its own pool of connections to PostgreSQL, whose size the values set
(`<role>.database.poolSize`, specification 7.1). When all of them are in use, requests and jobs wait for one. How many
connections PostgreSQL needs follows from the largest number of pods, not from the usual one:

```
max_connections >=   (api pods + 1)      × (api.database.poolSize + 1)
                   + (realtime pods + 1) × (realtime.database.poolSize + 1)
                   + (worker pods + 1)   × (worker.database.poolSize + 2)
                   + reserve
```

- The pods of a role are `<role>.replicas`, or with autoscaling `autoscaling.<role>.maxReplicas`. The one added to them
  is the new pod of a rollout.
- What is added to the pool is the connection of the readiness check, and in `worker` also the one it listens on for new
  jobs.
- The reserve is for migration, backup, operator and administration, 20 in the chart. PostgreSQL keeps three of them for
  superusers.
- A pod that is stopping keeps the connections it has open for up to 45 seconds next to its replacement, and is not in
  the formula. If the pools are often full, leave room for at least one more pod of each role; otherwise requests can fail during
  a rollout because PostgreSQL accepts no more connections.

The production profile needs 3 × 16 + 3 × 9 + 3 × 39 + 20 = 212, and with autoscaling up to six pods each
7 × 16 + 7 × 9 + 7 × 39 + 20 = 468; the minimal defaults need 132.

- **Bundled PostgreSQL:** the chart does this calculation itself and refuses values that do not fit in
  `postgres.maxConnections` (150; 500 in the production profile). Changing it restarts PostgreSQL, instance by instance.
- **External PostgreSQL:** compare the result with `show max_connections`, less what other applications on the server
  use. PostgreSQL's own default is 100, less than even the minimal defaults need. If the server cannot give more, lower
  the pools of `api` and `realtime` or the number of pods first.
- `worker.database.poolSize` follows from the queues of a pod (specification 5.9). With fewer connections, jobs wait for
  each other, and `worker` logs a warning at its start.
- More connections do not make PostgreSQL faster: it works on as many statements at a time as it has CPUs and disks for.
  If requests wait for connections, look for the slow statements first (`NachoDatabasePoolBusy` under Alerts).

How long a connection, a statement, a wait for a lock and an idle transaction may take is set next to the pool
(`connectTimeoutSeconds`, `statementTimeoutSeconds`, `lockTimeoutSeconds`, `idleInTransactionTimeoutSeconds`;
specification 5.5). A request that runs into one of the limits for statements or locks gets
`503 temporarily_unavailable`, and `api` logs it as "request ran into a limit of the database".

## Sign-in

Nacho signs people in itself (specification 5.3): registration, sign-in, one-time codes, passkeys and new passwords on
the pages of its web client, with the accounts in its own database, and identity providers over OpenID Connect next to the
password or in its place (below). The captcha of the registration:

```yaml
signIn:
  captcha:
    enabled: true      # the captcha of the registration; its key is in the Secret secrets.captcha (generated)
    complexity: 3000   # the most attempts a challenge needs; more costs bots more and old devices waiting time
    expireSeconds: 900
```

The emails of the sign-in (the link to register, the link to a new password, the notices) go through the SMTP server in
`smtp` like every other email, from `worker`; without it nobody can register. `signInRateLimit` limits the routes of the
sign-in per IP address; the lockout of an account after failed passwords and the brake below apply either way. The
NetworkPolicies let only Prometheus, the pod of `helm test` and the peers of `signIn.backchannelFrom` (below) reach the
internal port of `api`.

A new password must not be on the list of common passwords that comes with the server, nor follow a simple pattern such
as a name with digits (specification 5.3). Passwords that exist stay valid. Nothing is configured and no service asked.

### The brake per IP address

The lockout counts per account and does not see one password tried on many. `api` therefore counts what fails before
sign-in per IP address as well: a wrong password, one-time code, passkey, link or captcha solution. An address may fail
30 times at once, and once more for every ten seconds that pass; beyond that, `api` refuses every attempt from it
(`429`), the right password included. Successes do not count. The brake is always on and needs no particular Ingress
controller, but it has to know whose address it counts:

```yaml
api:
  trustedProxies: 1
```

`api.trustedProxies` is the number of proxies between the browser and `api`, the Ingress controller or the Gateway's
proxy included. Each writes the address it was called from at the end of `X-Forwarded-For`; `api` takes the entry that
many places from the end and believes nothing in front of it, which anybody can make up.

| In front of `api` | `trustedProxies` |
|---|---|
| The Ingress controller, which sees the addresses of the browsers: its Service has `externalTrafficPolicy: Local`, or the load balancer speaks the PROXY protocol | `1` |
| The Ingress controller behind a load balancer that passes connections on, with `externalTrafficPolicy: Cluster` and without the PROXY protocol: it sees the address of a node instead of the browser's | `0`, until that is changed |
| A proxy or CDN in front of the Ingress controller, each adding one entry. The controller has to trust the proxy, or it replaces the header with an entry of its own (Traefik: `forwardedHeaders.trustedIPs` of the entry point) | `2`, and one more for each further proxy |
| A load balancer that adds two entries, the browser's address and its own, as Google's Application Load Balancers do, straight in front of `api` | `2` |

Not every controller adds an entry: Traefik replaces the header if it does not trust whoever calls it, and
ingress-nginx always does unless both `use-forwarded-headers` and `compute-full-forwarded-for` are on. The header then
has one entry, the address the controller sees. The number is `1` if that is the browser's. If a proxy stands in front,
it is the proxy's, and so everybody's: leave the number at `0` until the controller trusts the proxy and passes its
entries on.

With `use-forwarded-headers` alone, ingress-nginx writes the address it finds in the header it receives, and `1` is
right. Limit `proxy-real-ip-cidr` to the proxies in front of it then; otherwise anybody can make the address up.

`signInRateLimit.ipDepth` counts only the proxies in front of Traefik. Where it names some, `api.trustedProxies` is one
more, and the chart refuses any other number but `0`.

- **With `0`** (the default, in the production profile too), `api` knows only the address of the connection: behind a
  proxy that is the proxy's, and so the same for everybody. Refusing it would let anybody lock out all others with 30
  wrong passwords. `api` then refuses nobody: once there were too many failures, each attempt, of everybody, waits two
  seconds. That slows down whoever tries one password after the other, not a script that sends many at once: against
  that, name the proxies or set up a limit at the Ingress controller. The lockout per account remains either way.
- **Too high** a number does the same: a request with fewer entries than named only waits. But whoever writes entries of
  their own then chooses the address `api` counts, and the brake no longer holds them.
- **Too low** a number takes a proxy for the browser. Then everybody shares one count, and 30 wrong passwords lock
  everybody out for as long as they go on. If in doubt, leave it at `0`.

To check the number, let a script fail with an address that has no account, and leave it running:

```sh
origin=https://app.nacho.example
while sleep 0.2; do
  curl --silent --output /dev/null --write-out '%{http_code} after %{time_total} s\n' "$origin/auth/sign-ins" \
    --header "Origin: $origin" --header 'X-Nacho-Csrf: 1' --header 'Content-Type: application/json' \
    --data '{"email":"nobody@nacho.example","password":"a wrong password"}'
done
```

About 30 answers per pod of `api` are `401`, then nearly all are `429`. If they stay `401` and begin to take two
seconds, the number is `0` or too high. **While the script runs**, sign in from another network, such as a phone
without Wi-Fi: if that is refused ("That was too much in a short time"), the number is too low, and anybody can lock
everybody out. Ten seconds after the script has stopped, the test says nothing any more, because the next attempt is
free again. The log of `api` has a line "too many failures before sign-in from one address" for each braked attempt,
with `refused` true or false and without the address.

People behind one address, in an office or a mobile network, share its count. Mistyping hardly uses it up, but one of
them can keep the others from signing in there on purpose.

### Identity providers

Next to the password, or instead of it, people sign in through identity providers over OpenID Connect (specification
5.3): Google, Microsoft, a company's Keycloak or any other. Each needs a confidential client at the provider with the
redirect URI `<publicUrl>/auth/callback/<id>`, and its client secret in the Secret `secrets.identityProviders`:
`googleClientSecret` and `microsoftClientSecret` for the presets, the provider's `id` for the others.

```yaml
signIn:
  password:
    enabled: true        # false: only the providers sign in; with one, /auth/login leads straight to it
  google:
    enabled: true
    clientId: 1234.apps.googleusercontent.com
  microsoft:
    enabled: true
    clientId: 00000000-0000-0000-0000-000000000000
    tenant: organizations   # common, organizations, consumers or your tenant's ID
  providers:
    - id: company
      name: Company login
      issuer: https://sso.example.com/realms/acme
      clientId: nacho
      emailTrusted: true    # the provider confirms addresses itself
      accounts: all         # registration: only addresses that registration.mode allows get an account
      followSession: true   # see below
  backchannelFrom:
    - namespaceSelector:
        matchLabels: { kubernetes.io/metadata.name: sso }
```

- An address a trusted provider reports as confirmed gets an account at once. Microsoft's never counts as confirmed
  (anybody who administers a tenant enters them), nor that of a provider with `emailTrusted: false`: Nacho sends a link
  to the address first.
- An address that has an account already links the provider only after the link sent to it, or after signing in with the
  account's password in the same browser; an account with one-time codes or a passkey only by the latter. People link and
  unlink providers in the settings of their account, as long as one way to sign in remains.
- The link works in the browser in which the sign-in began. Opened in another one, on the phone for instance, it asks
  for the sign-in to the account first; a new address gets its account only where the sign-in began. Links sent before
  the upgrade to the release that brings this count as opened in another browser. Its page names the provider, the
  identity and the account, and "This was not me" makes the link invalid.
- `followSession` keeps the provider's refresh token: the session ends when the provider's does, and signing out of
  Nacho ends the provider's session. Use it only for a provider that keeps a refresh token valid when it issues a new
  one (a Keycloak realm does by default; turn off "Revoke Refresh Token"), with an end-session endpoint. Its client gets
  the back-channel logout URL `http://<prefix>-api.<namespace>.svc:9090/auth/backchannel-logout/<id>` (the internal port,
  never published), and `signIn.backchannelFrom` names who may reach it through the NetworkPolicies. Without
  `followSession`, the provider only signs people in, and the session is Nacho's.

### Keycloak as an identity provider

A Keycloak the organization runs, the one Nacho signed people in with before the built-in sign-in or another, is an
identity provider like any other (specification 5.3); the chart brings no realm, theme or JARs for it, and nothing of
Nacho's changes its realm. Its client for Nacho, in the realm whose people sign in:

- confidential, with the standard flow (authorization code) and PKCE `S256`, without direct access grants;
- the redirect URI `https://<app host>/auth/callback/<id>`, where `<id>` is the provider's `id` in `signIn.providers`;
- for `followSession`, the back-channel logout URL
  `http://<prefix>-api.<namespace>.svc:9090/auth/backchannel-logout/<id>` with "Backchannel logout session required"
  on, and in the realm "Revoke Refresh Token" off. It runs in the same cluster: `signIn.backchannelFrom` names its
  namespace (and pods), and its own NetworkPolicies, if it has any, let it reach `api` on port 9090. A Keycloak outside
  the cluster cannot reach that port: its end of a session reaches Nacho only at the next renewal of the token.

```yaml
signIn:
  password:
    enabled: false          # only Keycloak signs in; with it as the only provider, /auth/login leads straight there
  providers:
    - id: company
      name: Company login
      issuer: https://sso.example.com/realms/acme   # with Keycloak's path prefix, if it has one
      clientId: nacho
      emailTrusted: true
      accounts: all         # Keycloak decides who signs in
      followSession: true
  backchannelFrom:
    - namespaceSelector:
        matchLabels: { kubernetes.io/metadata.name: sso }
```

Browsers and pods must reach Keycloak under the same address: it is the issuer of every token, and `api` fetches its
discovery and keys there. An account that exists already is linked at its first sign-in through Keycloak by the link
Nacho sends to its address, or after signing in with a password of Nacho's own in the same browser (Identity
providers). `task test:install:keycloak` rehearses this installation (Tested combinations).

### Passkeys and the host name

Next to one-time codes, people add passkeys to their account, which the sign-in then asks for after the password
(specification 5.3). There is nothing to set, but a passkey belongs to the host name of the installation (`hosts.app`),
and the browser offers it nowhere else:

- **A new host name ends every passkey.** Nobody can carry them over. People then sign in with a recovery code or a
  one-time code, remove the old passkeys in the settings of their account and add new ones. Tell them before the change
  to have their recovery codes at hand; for whoever has none left, `remove-second-factor` (below) opens the way back in.
  Whoever goes back to the old name has the passkeys again.
- **An IP address in place of a host name has none.** `api` logs "no passkeys under the
  installation's address" at its start, and the settings say that the browser cannot use passkeys there.
- Passkeys work only over HTTPS with a certificate the browser trusts.

How many accounts it concerns: `select count(distinct account_id) from account_passkeys;` in the database of Nacho.

### What whoever runs the installation does

People change their password, address, one-time codes and passkeys in the settings of their account. Whoever runs the
installation does three things from the command line, in a pod of `api` with its configuration, until platform
administration has pages for them (the Deployment carries the name of the release, here `nacho`). Each names the
account by its address and answers with the account's ID:

```sh
# An account for somebody, where nobody registers (registration.mode: off): a link to set the password goes to the
# address and holds for 30 minutes. After that, the person asks for a new one with "Forgot your password?".
kubectl exec deploy/nacho-api -c api -- /app/nacho account create anna@example.com
# Somebody lost the authenticator app or the passkey, and the recovery codes: one-time codes, passkeys and recovery
# codes go, the sign-in asks only for the password again, and the address gets a notice. Make sure first that it is
# really them asking.
kubectl exec deploy/nacho-api -c api -- /app/nacho account remove-second-factor anna@example.com
# A device was lost or stolen: every session of the account ends, the desktop app's too, the applications the person
# connected (mcp) lose their access, and wrong passwords from any browser count toward the lockout of the account again
# (during the rollout of the release that brings this, run it again once every pod is new).
kubectl exec deploy/nacho-api -c api -- /app/nacho account end-sessions anna@example.com
```

Somebody cannot sign in because others try wrong passwords on their account: they can still sign in with a browser in
which they signed in with their password in the last 90 days, whose attempts count apart (specification 5.3, "Known
browsers"), or set a new password with "Forgot your password?", which ends the lockout. Otherwise it ends by itself,
after 15 minutes at the latest once the attempts stop.

The commands exit with 1 when no account carries the address (or, for `create`, when one does already) and with 2 for
a command they do not know. With the password off (`signIn.password.enabled: false`), `create` refuses: the providers
decide who signs in.

## Values

The defaults in [`.infra/values.yaml`](../.infra/values.yaml) are a minimal setup for a single node: one pod per
component, one PostgreSQL instance, one NATS node, no backup, no virus scan, no NetworkPolicies and no limit before
sign-in. Every switch is described there. The production profile
[`.infra/values-production.yaml`](../.infra/values-production.yaml) comes with the chart and switches on what
production needs: two pods per role, two PostgreSQL instances, three NATS nodes, ClamAV, the backup,
the limit before sign-in through Traefik and the NetworkPolicies, the backup storage on other nodes than the database
and a file storage with one pod, and the pods of a distributed file storage on separate nodes (`separateNodes:
required`). Each of it can be switched on in an installation that already runs. Of the cluster it assumes Traefik in
the namespace `traefik`, Prometheus in `monitoring` and the CloudNativePG operator in `cnpg-system`; the environment's
values change that where the cluster differs.

The environment's own values go on top of the profile; [`values.example.yaml`](values.example.yaml) is the starting
point: hostnames, certificates, autoscaling, SMTP, the target of the copy outside the cluster, sizes, the distributed
setup of the file storage (decided at the first installation), External Secrets and the observability stack. The real
file lives in the repository of the environment from which ArgoCD rolls out (7.5), not here. `task chart:check` checks
the chart with the profile and the example, so that both match the chart.

To be decided before the first installation:

- `hosts`: the domain is open (specification 10, question 3).
- `backup.offsite`: the target is open (10, question 1). Without a target, it stays at `enabled: false`, and the backup
  exists only in the cluster (7.4). With one, its bucket is prepared before the installation (The target outside the
  cluster).
- `signIn.google` and `signIn.microsoft`: only once the applications have been created there (10, question 4).
- `smtp`: host, port and sender of the provider.
- `api.trustedProxies`: how many proxies stand in front of `api` (The brake per IP address).

## Settings of the installation

Who may register and who may create Spaces (specification 3.17):

```yaml
registration:
  mode: domains            # open, domains or off
  domains: [example.com]   # only with domains
spaces:
  creation: platform-admins   # everyone or platform-admins
platformAdmins: [ops@example.com]   # required with platform-admins
```

With `domains`, accounts that already exist under other domains keep signing in, and resetting the password still
works; a new address in the settings must be under one of the domains.

With `off`, whoever runs the installation creates accounts with `nacho account create` (What whoever runs the
installation does). Google, Microsoft and every provider with `accounts: registration` then only sign in to these
accounts.

Platform admins are the accounts whose confirmed address is in `platformAdmins` (specification 5.3, 5.4), compared
without regard to case. `api` decides it with every request: a change of the list takes effect when the pods of `api`
have restarted with it, and an account that changes its address leaves the list with it. The chart refuses
`spaces.creation: platform-admins` with an empty list, which would let nobody create a Space.

Keycloak's realm role `platform-admin` counts no more since the release that brings the built-in sign-in (Upgrading to
the built-in sign-in).

### Two accounts with one address

An address belongs to one account, without regard to case (specification 5.3). Until the release that made this a
rule of the database, the address of an account was a copy of Keycloak's that could lag behind, so that two accounts
could carry one address. The migration of that release stops with a message that names both accounts by their ID,
and no pod of the new release starts until the pair is settled. Look at both, as the user `postgres` in the database
`nacho`:

```sql
select id, email, created_at, deleted_at, (select count(*) from memberships m where m.account_id = a.id) as spaces
from accounts a
where id in ('<first ID>', '<second ID>');
```

Usually one of them is the account of a person who changed the address at Keycloak, and the other one carries it
since: give the account whose person no longer holds the address the address Keycloak holds for that person now, or
delete it in the web client if it is not needed. Changing the address by hand:

```sql
update accounts set email = '<the address Keycloak holds>', version = version + 1, updated_at = now()
where id = '<ID>';
```

Then start the upgrade again; the migration runs as soon as no pair is left.

The name under which browsers install the app (specification 3.16, 7.1) is the product name, Nacho, unless the
installation sets its own; it also ends the window title:

```yaml
appName: Example Chat   # one line, at most 40 characters
```

An app that is already installed takes a new name when the browser next reads the manifest, which on some systems
happens only after a while or never: there, whoever installed it installs it anew.

## Errors of the web client

Browsers report errors of the web client to `api` of the installation, without the message of an error, an address or
anything a person wrote, and to nobody else (specification 4.4). `clientErrorReports.enabled: false` switches that off:

```yaml
clientErrorReports:
  enabled: true
```

- `nacho_client_errors_total` counts them by build and kind (`uncaught`, `rejection`, `render`, `csp`); every build but
  that of the pod that answers counts as `other`. The dashboard shows them in the row "Web client", and the alert
  `NachoClientErrors` fires when the running build is much worse than those before it, and with more than 0.2 errors
  per open connection and hour at any build.
- Every report is a line in the log of `api`; `build` is the pod's there, `clientBuild` that of the client:
  ```json
  {"level":"WARN","msg":"error in the web client","build":"0.44.0","clientBuild":"0.44.0","kind":"render","name":"TypeError","stack":["assets/index-BxYz1234.js:12:3456"],"route":"/s/$slug/members","browser":"firefox 146"}
  ```
- A place in `stack` is one in the built files. The source behind it comes from the same build with source maps: the
  names of the files are the same, which also shows that the build is the right one. In a checkout of the release
  (`originalLine` counts from 0):
  ```sh
  cd apps/web && npm ci && npx vite build --sourcemap hidden
  node -e 'const [file, line, column] = process.argv[1].split(":");
    const map = JSON.parse(require("fs").readFileSync(`dist/${file}.map`, "utf8"));
    console.log(new (require("module").SourceMap)(map).findEntry(line - 1, column - 1))' \
    assets/index-BxYz1234.js:12:3456
  ```
- `kind: csp` is a violation of the content security policy, with the directive and what was blocked. A few are normal:
  extensions put things into pages. Many with the same `blocked` after a change of `hosts` or `objectStore` mean that the
  policy no longer fits the installation.
- The routes need no session, so anybody can send made-up reports, within the limit per IP address before sign-in
  (`signInRateLimit`) and those of `api` (specification 5.7). With another controller than Traefik, set the limit up
  there for `/api/v1/client-errors` and `/api/v1/csp-reports` too, for example through `ingress.signInAnnotations`.
  `api` tells the addresses of reports without a session apart only where `api.trustedProxies` names the proxies in
  front of it (The brake per IP address); otherwise they share one limit.

## Link previews

For the first three links of a message, `worker` fetches the page and shows its title, description, site name and
picture under the message (specification 3.20). These and the calls of custom slash commands (below) are the only calls
of the installation to addresses that members write, and they go through one guard (`internal/outbound`): only `http` and `https` on ports 80 and 443, no credentials
in the address, and never to an address inside the cluster or a private network, which the guard checks at the moment
it connects. At most three redirects, five seconds, 1 MiB of a page and 5 MiB of a picture per call; at most 60 pages per
Space and minute. `worker` already reaches the internet: its NetworkPolicy does not restrict outgoing traffic (7.1).

```yaml
linkPreviews:
  enabled: true                 # false: no previews in the whole installation
outbound:
  allowHosts: []                # if not empty, the only hosts called (and the names below them)
  denyHosts: [intern.example.com]
  internalHosts: []             # hosts that may lie in a private network, exactly these names
  blockedRanges: [34.118.224.0/20]   # the cluster's pod and service ranges where they are public addresses
  proxy: ""                     # http://proxy.internal:3128 for every call
```

- A cluster without a way to the internet switches previews off (`linkPreviews.enabled: false`) or names a proxy. With
  a proxy, the proxy resolves names and connects: the guard still checks scheme, port, host lists and addresses written
  as numbers, but the proxy itself must refuse addresses inside the network.
- The installation's own hosts (application, files) are never called; nothing needs to be listed for them.
- Private, loopback, link-local, carrier-grade NAT, multicast and the other ranges that do not lead to the internet are
  refused for IPv4 and IPv6. Clusters whose pods or services have public addresses name these ranges in `blockedRanges`.
- `internalHosts` opens the private network for exactly the names listed, for example an intranet whose pages members
  share. Locally it names the page server of the browser tests (`dev/manifests/pages.yaml`).
- A Space switches previews off in its settings; then nothing is fetched for its new links.
- `nacho_outbound_requests_total` counts the calls per purpose and result (`ok`, `refused`, `status`, `too_large`,
  `timeout`, `error`). The log names host, status and result of every call, never path or query.
- The pictures lie in the object storage under the prefix of their Space and do not count toward its quota. When a
  preview goes (with its message, its link or because its author removed it), its picture stays for 30 days like a
  deleted file (7.4).

## Images nobody scanned

A file is cleared as "not scanned" where the installation has no virus scanner (`clamav.enabled: false` without
`clamav.external.address`), and where `clamd` cannot look into it. People can open such a file, and its card says "Not
checked". By default `worker` makes no thumbnail of such an image, so it shows as a card to download instead of a
picture in the conversation: an image decoder would read what nobody has checked (specification 3.11, 5.10). Audio and
video play all the same: only the browser of whoever clicks opens them.

```yaml
unscannedThumbnails:
  enabled: false   # true: thumbnails also of images that nobody scanned
```

- `true` is the decision to let `worker` decode such images. It reads PNG, JPEG, GIF and WebP with the same bounds of
  size, memory and work as for a scanned image, a WebP whose header does not bound its decoding in a process of its own
  (specification 3.11). What a scanner would have added is the check for known malware before the decoder reads the
  file. The better answer where it fits is the scanner itself: `clamav.enabled: true` needs about 2 GiB of memory and a
  way to ClamAV's signature servers.
- The image keeps its notice: the conversation shows it in a frame that says "Not checked", and the list of files says
  so too.
- It holds for images cleared from then on. One cleared before stays a card; sent again, or forwarded, it gets its
  thumbnail if it is an image that gets one at all: up to 25 MB, and within the bounds of what decoding it takes
  (specification 3.11). `worker` restarts with the value, and a pod of before finishes the jobs it has taken without a
  thumbnail: let the rollout finish (`kubectl rollout status deployment/<name>`) before relying on it.
- `worker` says at its start that it is on: "thumbnails of images that nobody scanned switched on".
- The notice on such an image comes with the release that brings the switch. A tab that still runs the client of the
  release before shows these images without it until it reloads, and no time bounds that: a tab reloads by itself only
  once nothing holds it, such as a text in the composer, an open dialog or a call. Where the notice matters, switch it
  on some days after that upgrade and not with it: what is left then are tabs that nobody has reloaded since.
- In a channel shared with another Space, the copy of a file carries the mark of its original only from that release
  on. A copy recorded before, or by a `worker` pod of the release before while the upgrade runs, has none, and nothing
  rewrites it: it shows without the notice, and forwarded it gets a thumbnail like a scanned image, whatever the
  switch says.

## Incoming webhooks

A service posts into a channel through the address of an incoming webhook, `https://<app>/hooks/<ID>/<secret>`
(specification 3.23). The address is the credential: the database keeps the hash of the secret, and `api` logs and
traces the route, never the path.

- The Ingress forwards `/hooks/` to `api` with the limit per IP address before sign-in (`signInRateLimit`, 7.1). With
  another controller than Traefik, set that limit up there for `/hooks/` too; `api` checks the secret only behind it.
- Access logs of the Ingress controller or of a proxy in front of it contain the address with its secret. The chart
  switches none on. Where an installation keeps them, it treats them like the secrets, or drops the path for `/hooks/`.
- Whoever fears an address got out gives the webhook a new address or revokes it in the channel's "Webhooks"; both
  work at once. The audit log shows who created, replaced and revoked webhooks, never an address.
- The address of a workflow that starts from a webhook, `https://<app>/hooks/workflows/<ID>/<secret>` (specification
  3.25), lies under `/hooks/` too: what is said above about the limit and the access logs applies to it as well.
  Whoever fears one got out gives it "New address" in the workflow's channels, or switches the workflow off there;
  both work at once. `api` brakes each address at a burst of 10 calls and one a second (`workflow_hooks`), and counts
  a call the caps refuse in `nacho_workflow_runs_total` as `capped`.

## Custom slash commands

A Space's own slash commands call an address of the team's systems when somebody runs one (specification 3.10). `api`
makes these calls, through the same guard and with the same `outbound` values as the link previews above: only `http`
and `https` on ports 80 and 443, never inside the cluster or a private network unless `internalHosts` names the host.
A call is signed, follows no redirect and takes at most 3 seconds; a Space runs at most 10 at once per `api` pod. `api`
already reaches the internet: its NetworkPolicy does not restrict outgoing traffic (7.1).

```yaml
outboundIntegrations:
  enabled: true                 # false: no custom commands run in the whole installation
```

- A cluster without a way to the team's systems switches them off (`outboundIntegrations.enabled: false`) or names a
  proxy (`outbound.proxy`). Switched off, Spaces keep their commands; "Integrations" lists them as not running, and
  nobody can run them until the switch is on again. Link previews have their own switch.
- A system inside the company network that commands should reach goes into `outbound.internalHosts`, exactly by its
  name; that opens it to the link previews of the same installation too.
- `nacho_outbound_requests_total` counts the calls with the purpose `custom_command`; the log names the host and the
  status, never path or query, and a failed command answers the person with `command_failed` only.
- The system answers later through the `responseUrl` of a call, `https://<app>/hooks/commands/<ID>/<secret>`, for 30
  minutes and 5 messages. It lies under `/hooks/` and so under the Ingress's limit per IP address; what is said above
  about access logs applies to it as well.
- The secret of a command is sealed with the first of the session keys (`NACHO_SECRET_KEYS`) at the time it was
  created, and stays so: dropping that key makes the secret unreadable, and the command fails with `command_failed`
  until it is created anew (below, under the rotation of secrets).

## Event subscriptions

A bot is told what happens in its conversations through signed calls to an address of the team's (specification
3.26). `worker` makes these calls, in a queue of its own (`webhooks`, 20 at once per pod), through the same guard and
with the same `outbound` values as the link previews and custom commands above; `api` calls the address only for the
challenge, when a subscription is created, gets a new address or is enabled again, and for a test event. `worker` therefore reads
`outboundIntegrations.enabled` as well, and gets the `outbound` values even where link previews are off.

- `outboundIntegrations.enabled: false` switches subscriptions off with the commands: no subscription is created, no
  call is queued, and calls that wait are dropped. The subscriptions stay and go on once the switch is on again, without
  a `resync` for what happened meanwhile: tell the Spaces that use subscriptions when the switch was off, so that their
  receivers reload what they need over the API.
- A call takes at most 5 seconds and is retried for 24 hours; a subscription whose calls all fail for 24 hours is
  disabled when such a call gives up, and its bot tells the Space's owners and whoever created it in a direct message. Nothing of that concerns
  the operators: an address that fails is the Space's matter.
- `nacho_event_deliveries_total` counts the calls by result (`delivered`, `failed`, `given_up`, `dropped`),
  `nacho_outbound_requests_total` with the purpose `event_subscription` by what the address answered. A backlog in
  the queue `webhooks` raises `NachoJobsBehind` like any other queue: then the worker pods do not keep up with the
  calls, usually because many addresses answer slowly; more pods help. One Space with many calls waiting for slow
  addresses is enough to raise it, without any other Space waiting: `nacho_event_deliveries_deferred_total` with the
  reason `limit` then grows by several a second (below).
- One Space does not hold up the others: it makes at most 600 calls a minute and takes at most 5 of the 20 calls a pod
  makes at once, and an address that times out five times in a row is left alone for half a minute, then longer each
  time, up to ten minutes. `nacho_event_deliveries_deferred_total` counts how often a call was put off for that, by
  `reason` (`budget`, `limit`, `timeouts`), never by Space; a call that waits long counts more than once.
- Each call is a row in `event_deliveries` until it is finished; of the finished ones, the last 100 per subscription
  stay. A subscription with more than 1,000 calls waiting pauses for a minute, so a Space cannot fill the queue
  without end.
- The log names the host and the status of a call, never its path, its query or its body.

## Web requests of workflows

The step "Send a web request" of a workflow calls an address of the team's systems and reads what it answers
(specification 3.25). `worker` makes these calls, in a queue of its own (`workflow_requests`, 20 at once per pod),
through the same client, guard and `outbound` values as the event subscriptions above; `api` only checks an address
with the guard when a workflow is saved. The chart needs nothing of its own: `worker` has the `outbound` values with
`outboundIntegrations.enabled`.

- `outboundIntegrations.enabled: false` switches these steps off with the commands and subscriptions: a workflow with
  such a step runs nowhere and its list says why (`integrations_off`), nobody publishes it, and a call under way fails
  its run with `request_failed`. The workflows stay and run again once the switch is on.
- A call takes at most 5 seconds and reads at most 64 KiB; a timeout, a failed connection, `429` and a status from
  500 on are tried three times more within about a minute, then the run fails. A Space makes at most 60 calls a
  minute; what goes beyond waits for the next minute. None of that concerns the operators: the history of the workflow
  says what the system answered.
- `nacho_outbound_requests_total` counts the calls with the purpose `workflow`. A backlog in the queue
  `workflow_requests` raises `NachoJobsBehind` like any other queue: then the worker pods do not keep up with the
  calls, usually because many systems answer slowly; more pods help.
- The log names the host and the status of a call, never its path, its query, its data or its answer.

## Domains of a Space

Owners can let everybody with a confirmed address under their domain join a Space without an invitation, once a TXT
record at `_nacho-verification.<domain>` proves that the domain is theirs (specification 3.36). `api` looks the record
up when an owner chooses "Check", `worker` once a day for every proven domain. There is nothing to configure and no
switch; `registration.mode` and `registration.domains` keep deciding who gets an account at all.

- The pods ask the name servers of the cluster, so these have to resolve public names. Where the company network answers
  for a domain itself (split DNS), the record belongs there: that is the answer the pods get.
- A lookup that fails changes nothing and is made again an hour later. `worker` then writes "records of domains not
  looked up" with their number and the IDs of up to ten of them, `api` "record of domain not looked up" with the Space
  and the ID of the domain; neither names the domain. As long as no answer comes, the domain keeps letting people in:
  look into IDs that come up for days (table `space_domains`). Once the record was last found more than two days ago,
  the owners see since when. A name server that answers that a record does not exist although it does is something else:
  after seven days the domains lapse, and the owners get an email. They prove them again with "Check".
- The lookups go out on port 53 to the name servers of the cluster only, and never to an address a domain names.

## Connected applications

People let an application they already use, such as an AI assistant, work in Nacho as them, over the Model Context
Protocol (MCP) at `<publicUrl>/mcp` (specification 3.30). It sees what the person sees, in the Spaces they chose, and
its provider receives what it reads. Three have to agree:

1. The installation: `mcp.enabled`, on by default. With `false`, neither the address nor the settings below exist, and
   connections made before reach nothing.
2. An owner of each Space, in its settings: "Open this space to applications", off by default. Tell the owners what it
   means before they do: every member may then hand everything they can read there to a provider of their choice.
3. The person, on Nacho's page, with their password unless they have just signed in: which of these Spaces, and whether
   the application may also write.

```yaml
mcp:
  enabled: true
  applications: []              # applications Nacho cannot ask about themselves, see below
```

- An application introduces itself with an address, behind which its provider describes it. `api` reads that document
  through the same guard and with the same `outbound` values as custom commands: with `outbound.allowHosts`, the host of
  that address has to be listed. `nacho_outbound_requests_total` counts it with the purpose `application`, and the log
  names the host and the result.
- `nacho_mcp_calls_total` counts the calls by tool and result, without person, application or content.
- A connection ends after 30 days without use, after 90 days in any case, when the person disconnects it in their
  profile, and with a new password. `nacho account end-sessions` ends all of an account (What whoever runs the
  installation does). The audit log of a Space names who connected which application and why it ended.
- `signInRateLimit` covers `/auth/token` too, where applications renew their access: those of one provider come from few
  addresses and share the limit of 20 requests a second.
- What others write in Nacho can mislead the model behind an application. Nacho limits what comes of it to the Spaces
  and rights the person chose; it cannot rule it out. What an application writes carries "via" and its name for
  everybody, calls nobody together (`@channel`, `@here`) and gets no link previews.

### Connecting an application

The person finds the address in their profile under "Connected applications", with a button that copies it, and enters
it in the application, which then opens Nacho in the browser. The steps below follow the documentation of the providers
as of December 2026; their menus change.

| Application | Where the address goes | What has to reach what |
|---|---|---|
| Claude on the web, on the desktop and on the phone | Settings, Connectors, "Add custom connector"; in a Team or Enterprise plan an owner adds it for the organization first, then each person connects | Anthropic's servers call the installation: `hosts.app` has to be reachable from the internet, on port 443 |
| Claude Code | `claude mcp add --transport http nacho https://app.nacho.example/mcp`, then `/mcp` in Claude Code to sign in | Only the person's computer calls the installation, so one that is reachable in the company's network alone works |
| ChatGPT | Plugins, "+", "Add custom MCP server", with OAuth and, for the client, the Client ID Metadata Document (CIMD), not dynamic registration | OpenAI's servers call the installation, as above |
| Any other | Where it takes the address of a remote MCP server over HTTP | It has to support OAuth 2.1 with a Client ID Metadata Document, or be named in the values |

Nacho does not let applications register themselves (Dynamic Client Registration). One without a document about itself,
and every one where `api` has no way to the internet, is named in the values, with the addresses the browser may go back
to; its provider's documentation names them. The person then enters the name as the "client ID" and leaves the secret
empty. Claude Code, for example, in an installation without a way out:

```yaml
mcp:
  applications:
    - clientId: claude-code
      name: Claude Code
      redirectUris: [http://localhost/callback]   # on the person's own computer, any port fits
```

```sh
claude mcp add --transport http --client-id claude-code nacho https://app.nacho.example/mcp
```

When it does not work:

- *Nacho says that the application could not be verified:* `api` could not read its document, or the document names
  another address. The line `outbound call` in the log of `api` has the host and the result; `refused` means that
  `outbound` does not let it through, `ok` that the document came and does not fit. Without such a line, the
  application introduced itself with a name that `mcp.applications` does not have, or with an address that is no
  `https` one; `application not recognized` is all the log has then.
- *A Space cannot be chosen:* it is closed to applications, or the person is a guest there. The page says which.
- *The application asks to sign in again and again:* its access has ended. Connecting it again helps.
- *The application finds the address, but no sign-in:* everything under `/mcp`, `/auth/` and
  `/.well-known/oauth-` has to reach `api`. The chart's Ingress and routes do that; one of your own, or a proxy in front,
  may not.

## Calls

Audio and video calls with screen sharing go through a media server, LiveKit (specification 3.29, 5.15): every
browser sends its microphone, camera and screen to it once, and it forwards them to the others in the call. `api` hands
a browser a token for the room of one call, the media server reports who joins and leaves to `api`'s internal port, and
`worker` compares every minute who is still in the room. Without a media server, the default, conversations offer no
calls. The chart brings one (`calls.enabled`) or uses one that already runs (`calls.external`), never both.
`calls.maxParticipants` (50) bounds every call; `api` refuses whoever would be one too many.

### The chart's media server

`calls.enabled: true` runs LiveKit as one pod, `nacho-livekit`, with its TURN server built in; the key pair it shares
with `api` is in the Secret `nacho-calls`, which the chart's job generates (Secrets). Browsers reach it as follows;
for the media they try the three ways in this order:

| Way | Address | Through |
|---|---|---|
| Signalling, a WebSocket under `/rtc` | `https://<hosts.calls>` | The Ingress or HTTPRoute of `hosts.calls`, certificate in `ingress.tlsSecrets.calls` |
| Media over UDP, every call on one port | UDP 7882 at `calls.media.nodeIP` | The Service `nacho-livekit-media`, a load balancer |
| Media over TCP, where UDP does not get through | TCP 7881 at the same address | The same Service |
| TURN over TLS, where only HTTPS gets through | `turns:<hosts.turn>:443` | The ingress controller, by the name in the TLS handshake (SNI); certificate in `calls.turn.tlsSecret` |

In the firewall in front of the cluster, open UDP 7882 and TCP 7881 to the load balancer, next to TCP 443 to the
ingress controller. On the browsers' side nothing needs to be opened: outgoing UDP 7882, TCP 7881 or TCP 443 alone
suffice. TURN is the fallback: slower, and the media server relays each such stream through its TURN server as well.

**A load balancer with UDP.** The media server names one address to every browser for both ports: that of the load
balancer. The ports stay the same from the load balancer to the pod; Pod Security "restricted" allows no port on the
node, and a NodePort would change the numbers. Reserve a static public address at the provider, and give it to the
Service with the provider's annotations and to LiveKit as `nodeIP`:

```yaml
hosts:
  calls: calls.chat.example.com
  turn: turn.chat.example.com
ingress:
  tlsSecrets:
    calls: nacho-calls-tls
calls:
  enabled: true
  media:
    nodeIP: 203.0.113.10       # the reserved address of the load balancer
    useExternalIP: false
    service:
      annotations: {}          # the provider's, for a network load balancer with this address
  turn:
    tlsSecret: nacho-turn-tls
```

The Service carries both protocols; not every provider takes UDP and TCP on one load balancer, so check that first.
`externalTrafficPolicy: Local`, the default, keeps the browsers' addresses and leads only to the node of the pod;
`Cluster` hides the addresses, and ICE finds the way all the same. `kubectl get service nacho-livekit-media` shows the
address the load balancer got: it must be `nodeIP`.

**A single node.** Where the load balancer is the node itself, as with k3s' ServiceLB, leave `nodeIP` empty and
`useExternalIP: true`, the default: LiveKit asks public STUN servers under which address the pod reaches the internet,
and that is the node's. Wherever the load balancer has another address, as with MetalLB or in a cloud, set `nodeIP`.

**Without UDP.** Without a load balancer, or behind a firewall that opens only 443: `calls.media.service.type:
ClusterIP` and `calls.media.useExternalIP: false`. The media then goes only through TURN over TLS, as for a browser
behind a strict firewall: calls work, with a little more delay, and every stream passes the ingress controller. The
local cluster runs this way.

**TURN over TLS.** LiveKit names TURN to the browsers always on port 443 of `hosts.turn`. With Traefik
(`calls.turn.route: traefik`, the default), the chart creates an IngressRouteTCP on the entry point `websecure`
(`calls.turn.entryPoints`): Traefik recognizes the host name, terminates TLS with the certificate in
`calls.turn.tlsSecret` (empty: its default certificate) and passes the stream to port 5349 of the Service
`nacho-livekit`. Traefik's read timeout (`readTimeout`) does not apply to it. That works with Gateway API as well, as
long as Traefik runs. The TURN server relays into the pod by the pod's own address, which must be IPv4 (single-stack,
or dual-stack with IPv4 first). With another ingress controller: `calls.turn.route: none`, and route TLS for `hosts.turn` on
443 yourself, terminated, as plain TCP to `nacho-livekit:5349`; whatever passes it on must be what
`networkPolicies.ingressController` selects.

**One pod.** It carries every call of the installation (`calls.resources`, sizing below). Without Redis, a second pod
would hold rooms of the same name apart from the first, so the chart runs exactly one and stops it before starting the
new one (Recreate). A new LiveKit version in a release, a changed `calls` setting or a new key pair therefore breaks
off every call that runs, and people join again: roll such a change out at a quiet time. The pod settings under
`calls` place the pod, for example on a node with a good network (Existing clusters). Its NetworkPolicy admits the
signalling and TURN only from the ingress controller, the API only from `api`, `worker` and the load test, the metrics
from Prometheus, and the media ports from anywhere.

### An existing media server

`calls.external` instead of `calls.enabled` uses a LiveKit that already runs in the same cluster:

```yaml
calls:
  external:
    publicURL: https://calls.example.com     # where browsers reach it, https only
    apiURL: http://livekit.media.svc:7880    # its API inside the cluster; empty: publicURL
    namespaceSelector:                       # where it runs, for the NetworkPolicy of api
      matchLabels: { kubernetes.io/metadata.name: media }
secrets:
  calls: livekit-nacho                       # apiKey and apiSecret of a key of that LiveKit
```

The Secret exists before the installation, with a key pair that LiveKit knows (its `keys`); the job does not generate
it. That LiveKit must report to `http://nacho-api.<namespace>.svc:9090/calls/events`, signed with that key
(`webhook.urls`, `webhook.api_key`), and its own NetworkPolicies must let it reach that port; with `networkPolicies`,
the chart lets in what `namespaceSelector` and `podSelector` select and refuses to render without either. It creates a
room at the first join (`room.auto_create: true`), removes it 20 seconds after the last person left
(`room.departure_timeout`) and bounds it at `calls.maxParticipants` (`room.max_participants`), as the chart's does;
how browsers reach its media and TURN is up to whoever runs it. Nacho uses its tokens, three calls of its room service
(`ListParticipants`, `RemoveParticipant`, `DeleteRoom`) and its webhooks. Every key that LiveKit knows can sign tokens
for Nacho's rooms; the comparison every minute takes out anybody Nacho did not let in, but until then they are in the
call. Give a LiveKit shared with other applications only this installation's keys, or run one of its own. The version
that the chart brings is in its `files/image-values.yaml`; try another one before relying on it.

### Sizing of calls

What the media server needs grows with the media it forwards, and its bandwidth matters more than its CPU. A browser
sends, with the client library's defaults that the web client keeps: from a camera, 720p with two smaller layers
(simulcast), up to about 2.3 Mbit/s; from a shared screen, 1080p at 15 frames per second, up to about 2.5 Mbit/s; from
a microphone, up to 48 kbit/s, next to nothing while it is silent. Each browser receives every video it shows in the
size of its tile (adaptive stream), from a few hundred kbit/s for a small tile up to the full rate for a shared
screen, and the audio of whoever speaks. Into the media server goes the sum of what is sent; out of it, for every
person, what that person shows. A call of ten with every camera on thus sends about 23 Mbit/s in and, with nine small
tiles per person, about 30 Mbit/s out; a shared screen adds 2.5 Mbit/s in and up to 22.5 Mbit/s out to the nine
others.

Measured with the load test below, the media server limited to four CPUs of a laptop (Apple silicon, Docker), with
the simulated people at high quality:

| Call | CPU | Into the media server | Out of it |
|---|---|---|---|
| 20 people, 4 with camera | 0.12 cores | 12 Mbit/s | 44 Mbit/s |
| 50 people, 10 with camera (two runs) | 0.25 and 0.36 cores | 30 and 27 Mbit/s | 125 and 115 Mbit/s |
| 50 people, 25 speaking without camera | 0.14 cores | 1.5 Mbit/s | 7 Mbit/s |

Its memory went from about 60 MiB without a call to 250 MiB with the meeting of fifty. The simulated viewers receive
at most six streams each; browsers that show more tiles, or everyone's audio, receive more. Plan about one core per
250 Mbit/s out of the media server, with room above what was measured, and a network for its node that carries every
call at once; 125 Mbit/s out are about 56 GB an hour, which a cloud bills as egress. By these numbers, the defaults
(500m requested, no CPU limit, 2 GiB of memory at most) leave room for several meetings of fifty at once; the load
test measures an installation's own. The limit is that of one node: more calls at once than one node carries need
several pods with Redis, a later step (specification 5.15). Through TURN, the ingress controller carries the stream
as well.

### Media load test

`task test:calls:load` runs LiveKit's load tester (`lk load-test`, image `livekit-cli`) as a pod against the media
server of the local cluster and measures its CPU and traffic once everybody is in: by default 4 people with camera and
16 who watch, for two minutes. Other numbers are options of `lk load-test`, for example
`task test:calls:load -- --video-publishers 10 --subscribers 40 --duration 3m`; more than `calls.maxParticipants` are
refused. The tester reaches the media server directly, without TURN, and signs with the key pair from the Secret,
which stays in the cluster; its room belongs to no call, so `api` logs a warning for every join and leave. Locally the
numbers are those of the laptop's CPU; for those of a production installation, run the same pod there at a quiet
time (`dev/scripts/calls-load.sh`, with the release `nacho`).

### Monitoring calls

The dashboard's row "Calls" shows the running calls and their people, the media traffic, and the requests between
`api` or `worker` and the media server. `NachoDeploymentUnavailable` covers `nacho-livekit`, `NachoMetricsMissing` its
metrics, and `NachoMediaRequestsFailing` reports when every request of one kind fails (Alerts).

## Sizing

With the production profile and without autoscaling, the chart requests about 2.1 CPU and 8 GiB of memory, 0.3 CPU
and 768 MiB more with the file storage as a distributed setup and 0.5 CPU and 512 MiB more with calls; the minimal
defaults, with one pod each and without `clamd` and the backup storage, about 0.8 CPU and 1.8 GiB:

| Component | Pods (profile / defaults) | Requested per pod | Memory limit per pod |
|---|---|---|---|
| `api`, `realtime` | 2 / 1 each | 100m, 128 MiB | 512 MiB (`realtime` 1 GiB) |
| `worker` | 2 / 1 | 100m, 384 MiB | 768 MiB, of it 256 MiB for the process that decodes certain images (specification 3.11) |
| PostgreSQL | 2 / 1 | 250m, 512 MiB | 2 GiB |
| NATS | 3 / 1 | 110m, 400 MiB | 832 MiB |
| `clamd` with `freshclam` | 2 / none | 210m, 2.1 GiB | 6 GiB, briefly twice the signatures while they are replaced |
| Object storage | 1 / 1, 4 to 16 as a distributed setup | 100m, 256 MiB | 1 GiB |
| Backup storage | 1 / none | 100m, 256 MiB | 1 GiB |
| Media server of calls, only with `calls.enabled` | 1 / none | 500m, 512 MiB | 2 GiB; what it needs grows with the calls (Calls) |

Volumes: 20 GiB per PostgreSQL instance, 20 GiB per pod of the object storage and 100 GiB for the backup; `clamd` uses up
to 5 GiB of ephemeral storage per pod. The files of a Space occupy at most twice its quota, deleted ones and thumbnails
included: 10 GiB with the quota of 5 GiB (specification 3.11). Two Spaces that use all of it fill the 20 GiB of the object
storage, so size it by the number of Spaces you expect to do so. The pictures of link previews, the copies of files in
shared channels and the files of the web client come on top, and while a Space imports from Slack, its export of up to
1 GiB (specification 3.34).

A Space at the second bound takes no more uploads until files deleted 30 days ago are removed; its owners see that in
the settings and cannot speed it up. If it needs room before that, give it a higher quota, which holds from the next
upload on; the second bound follows, and so does what the object storage has to hold:

```sql
update spaces set file_quota = 10 * 1024::bigint ^ 3 where slug = '…';   -- 10 GiB in use, 20 GiB in all
```

The roles scale by CPU and, with prometheus-adapter, by connections and backlog
(above); a `realtime` pod holds at most 5000 connections. The load tests (specification 4.1) measured the roles up to
10,000 connections; where the limits of an installation lie depends on its activity more than on its number of accounts.

A connection in use costs PostgreSQL a few MiB of memory. The limit of 2 GiB is meant for the pools of the two profiles;
whoever raises pools, pods and `postgres.maxConnections` far beyond them raises `postgres.resources` as well.

The hourly sync of the files (`nacho-backup-files`) costs about the same whether anything changed or not, because it
lists the file storage three times and the backup storage twice: five requests per 1000 files, and a few for every
Space. An S3 service outside the chart may charge for them. A file costs requests of its own only when it is new or
gone, so the latency to a storage hardly matters. What does is the number of files, above all in the largest Space: the
more a folder has, the longer the bundled storage takes for every thousand of them, so twice the files take three to
four times as long. An unchanged run, measured on a laptop with the limits of the chart (a preview counts as a file):

| Files | Duration | Memory of the job |
|---|---|---|
| 150,000 in 300 Spaces | 11 s | 100 MiB |
| 400,000 in 8 Spaces | 47 s, with a higher limit | 650 MiB |
| 50,000 in one Space | 14 s | 100 MiB |
| 200,000 in one Space | 2 to 2.5 min | 340 MiB |
| 300,000 in one Space | not measured | 490 MiB |
| 400,000 in one Space | killed for its memory | more than 512 MiB |

So memory runs out before the hour does. What the job needs at most: about 50 MiB, 1.5 KB for every file in the eight
largest Spaces together, which are listed at the same time, and 0.35 KB for every file there is. Its limit of 512 MiB
(`backup.jobResources`) is enough for 200,000 files in the eight largest Spaces, or for a million in small ones, but not
for both; raise it before that, at the latest when a run ends with `OOMKilled`. With enough memory, a run takes longer
than an hour from about one million files in one Space on (extrapolated, not measured). Losing the file storage then
costs more than an hour of files, everything since the start of the last run that succeeded, and `NachoBackupOverdue`
fires once none has succeeded for three hours.

## Secrets

The table below lists every Secret and its fields. Without External Secrets and with `secrets.generate` (the default), a
job of the chart creates before every installation and upgrade (hook `PreSync` in ArgoCD, `pre-install` and
`pre-upgrade` in Helm) the Secrets that need nothing but random values, that the values switch on, and that are missing:
`nacho-app`, and with the bundled data stores `nacho-db-app`, `nacho-db-migrate`, `nacho-nats`, `nacho-object-store` and
`nacho-backup-store`, as well as `nacho-push`, `nacho-captcha` and, with the chart's media server of calls,
`nacho-calls`. It never reads or changes a Secret that exists: whoever wants values of their own creates the Secret
before the installation, and a later change stays. The others are always created before the installation: SMTP, the
identity providers, the copy outside the cluster, and the credentials of an external service or of an existing media
server. The job needs the right to create a ServiceAccount, a Role and a RoleBinding in the namespace;
without it, switch it off (`secrets.generate: false`) and create every Secret beforehand.

The generated Secrets do not belong to the release: `helm uninstall` and ArgoCD's pruning leave them, because the data
they open may still be there (Uninstalling). Their values exist only in the cluster. Copy them to a place outside it
after the first installation, for example into a password vault, and recreate them from there before reinstalling after
the cluster is lost (Restore). Update the copy after every change: a rotation, a value changed by hand, and a Secret the
job creates because a switch was turned on later or a new release needs it; whatever the copy lacks, the job generates
anew at the restore. Without the session keys of `nacho-app`, a restored database signs everybody out and cannot open
the secrets of custom commands and event subscriptions or the one-time codes of accounts, also those sealed with a key
added after the copy was made. The same holds for a Secret of these names that you created yourself: the job leaves it,
the list below does not show it, and only your copy brings it back.

Four cases need care:

- Secrets that arrive with the chart itself, in `extraObjects`, as Sealed Secrets or as ExternalSecrets of one's own,
  come after the job, which has already created random ones: depending on the tool, theirs are refused or replace
  values the installation already uses. Switch the job off for them (`secrets.generate: false`).
- Moving to OpenBao later: put the values in use there (`kubectl get secret … -o yaml`), not new ones. New values would
  replace those the data still needs: the session keys would no longer fit.
- Rotating: change a generated Secret in place (Rotating keys); never delete it, or the job creates a new value, with
  the same consequence.
- Several names under `secrets` may point to one Secret, for example one for every random key: the job creates it once
  with the fields of all of them, and the chart refuses two that need different values in one field or different
  types, as well as one name for the file and the backup storage: the application must not hold the backup storage's
  keys. Once it exists, the job adds nothing to it: a switch turned on later (for example the backup, captcha or Web
  Push) needs its fields added by hand, and a Secret of such a name that you create yourself needs the fields of all
  of them from the start.

To list them, without their values (the names carry the prefix of their installation):

```sh
kubectl get secrets --selector app.kubernetes.io/component=generated-secret
```

### In OpenBao

With `externalSecrets.enabled`, the chart creates one ExternalSecret per Secret, and no job generates any. It takes all
fields of the entry `<externalSecrets.prefix>/<secret name>` from the store `externalSecrets.storeRef`, by default
`nacho/nacho-app` and so on from the ClusterSecretStore `openbao`. How the store reaches OpenBao and authenticates there
is up to the cluster; the chart knows only its name. Only the Secrets that the other switches need are created.

| Entry | Fields | Source |
|---|---|---|
| `nacho/nacho-app` | `NACHO_SECRET_KEYS` | The session keys: 32 bytes in Base64, several separated by commas (5.3) |
| `nacho/nacho-db-app` | `username` = `nacho_app`, `password` | freely chosen |
| `nacho/nacho-db-migrate` | `username` = `nacho_migrate`, `password` | freely chosen |
| `nacho/nacho-nats` | `username`, `password`, `routePassword` | freely chosen for the chart's NATS: what the roles sign in with, and its nodes to each other. Only letters and digits, and no line break at the end: with another `routePassword`, several nodes do not start and write it into their log. The name is that of the resources of NATS, or `nats.credentials.secret`. For an external NATS, `username` and `password` or `credentials`, the content of a credentials file, from there (only with `externalNats.auth`) |
| `nacho/nacho-object-store` | `accessKey`, `secretKey` | freely chosen for the chart's storage, otherwise from the S3 service; whoever holds it can serve scripts on the application's origin (specification 4.2) |
| `nacho/nacho-backup-store` | `accessKey`, `secretKey` | likewise, for the backup storage, also as to scripts: a restore brings `web/` back |
| `nacho/nacho-backup-offsite` | `accessKey`, `secretKey`, `cryptPassword`, `cryptSalt` | credentials from the target outside the cluster; the two rclone crypt keys freely chosen (only with `backup.offsite.enabled`) |
| `nacho/nacho-smtp` | `username`, `password` | from the SMTP provider (only with `smtp.auth`) |
| `nacho/nacho-push` | `vapidPrivateKey` | the private key for Web Push (only with `push.enabled`) |
| `nacho/nacho-captcha` | `hmacKey` | freely chosen (only with `signIn.captcha.enabled`) |
| `nacho/nacho-identity-providers` | `googleClientSecret`, `microsoftClientSecret`, and one field per entry of `signIn.providers`, under its `id` | from the Google and Microsoft consoles and from each provider (only if one of them is enabled) |
| `nacho/nacho-calls` | `apiKey`, `apiSecret` | the key pair `api` shares with the media server of calls: letters and digits, `apiSecret` at least 32 of them; freely chosen for the chart's, from an existing LiveKit's keys with `calls.external` (only with calls) |

The values are best generated where they belong, without a detour through a file. With the OpenBao CLI and a KV store
of version 2 at `secret` (the path depends on the store):

```sh
bao kv put -mount=secret nacho/nacho-app NACHO_SECRET_KEYS="$(openssl rand -base64 32)"
bao kv put -mount=secret nacho/nacho-db-app username=nacho_app password="$(openssl rand -hex 32)"
bao kv put -mount=secret nacho/nacho-nats username=nacho password="$(openssl rand -hex 32)" \
  routePassword="$(openssl rand -hex 32)"
bao kv put -mount=secret nacho/nacho-captcha hmacKey="$(openssl rand -hex 32)"
bao kv put -mount=secret nacho/nacho-calls apiKey="$(openssl rand -hex 10)" apiSecret="$(openssl rand -hex 32)"
# Web Push: the 32 bytes of a private key on P-256 in base64url.
bao kv put -mount=secret nacho/nacho-push vapidPrivateKey="$(openssl ecparam -name prime256v1 -genkey -noout \
  | openssl ec -outform DER 2>/dev/null | dd bs=1 skip=7 count=32 2>/dev/null | base64 | tr '+/' '-_' | tr -d '=')"
```

The rclone crypt keys (`cryptPassword`, `cryptSalt`) additionally belong in a place outside the cluster and outside
OpenBao, for example sealed in a password vault: without them the copy outside the cluster cannot be read, and it is
precisely when the cluster is lost that they are needed (7.4).

Whether a Secret has arrived is shown by the status of its ExternalSecret, without revealing a value:

```sh
kubectl get externalsecrets
```

`SecretSynced` in every row means all Secrets are in place.

## The target outside the cluster

With `backup.offsite.enabled`, a job copies both buckets of the backup hourly to an S3 service at another provider or
location (specification 7.4). An emptied backup storage does not empty the target: the job then refuses to delete
anything there (The backup storage was emptied). Against the rest only earlier versions help: an object that was cut off
or replaced in the cluster is overwritten at the target, and whoever gets hold of the job's credentials can delete
everything there. A bucket that keeps them is therefore part of the installation, not an option. With the AWS CLI, which
talks to any S3 service, and an administrator's credentials for it:

```sh
export AWS_ENDPOINT_URL=https://s3.offsite.example
aws s3api put-bucket-versioning --bucket nacho-backup --versioning-configuration Status=Enabled
# Otherwise every version stays forever: earlier ones go 30 days after they were overwritten or deleted, and with the
# last of them the mark that the deletion left.
aws s3api put-bucket-lifecycle-configuration --bucket nacho-backup --lifecycle-configuration '{"Rules": [{
  "ID": "earlier-versions", "Status": "Enabled", "Filter": {"Prefix": ""},
  "NoncurrentVersionExpiration": {"NoncurrentDays": 30}, "Expiration": {"ExpiredObjectDeleteMarker": true}}]}'
```

Check it before the first run, and again after every change to the bucket:

```sh
aws s3api get-bucket-versioning --bucket nacho-backup                # "Status": "Enabled"
aws s3api get-bucket-lifecycle-configuration --bucket nacho-backup   # the rule above
```

- The job's own credentials (`nacho-backup-offsite`) must not be able to delete versions (`s3:DeleteObjectVersion`) or
  to change versioning and lifecycle; with those rights, whoever takes over the cluster removes the earlier versions
  too. They do need to read the versioning (`s3:GetBucketVersioning`): every run does and writes a line with `WARNING`
  to its log if it is off or cannot be read. The run still succeeds, and no alert fires for it.
- Object lock goes further: until the retention period ends, nobody deletes a version. It switches versioning on and
  usually has to be chosen when the bucket is created (`aws s3api create-bucket … --object-lock-enabled-for-bucket`);
  `aws s3api get-object-lock-configuration --bucket nacho-backup` shows it. A default retention period works with
  services that accept uploads without a checksum, as RustFS and MinIO do. AWS S3 requires one in such a bucket
  according to its documentation, and rclone sends none for encrypted objects up to 200 MiB: there, stay with
  versioning (not tried against AWS).

## First installation

1. Cluster and namespace as above; create the entries in OpenBao, or the Secrets in another way. Without External
   Secrets, the chart's job generates those that need only random values; create only the others (Secrets). With
   `backup.offsite.enabled`, prepare the bucket outside the cluster and check its versioning (above).
2. Put the values of the environment in its repository and create the Application in ArgoCD with the chart from the
   registry and `values-production.yaml` under `valueFiles`, before the environment's values (Getting a release).
   Without ArgoCD, `helm install` as shown there.
3. Wait until everything is ready. Pods that need a Secret wait until External Secrets has created it; CloudNativePG
   creates the database, and the three roles migrate it in their init container.

   ```sh
   kubectl get externalsecrets,clusters.postgresql.cnpg.io,pods
   helm test nacho --namespace nacho --logs   # with ArgoCD: the test pod by hand (Getting a release)
   ```
4. Register once (with registration off, create the account with `nacho account create`; with only identity providers,
   sign in through one), create a Space, send a message and upload a file. The file must have been checked after a few
   seconds; if it stays at "Being checked …", `clamd` has no signatures yet
   (`kubectl logs deploy/nacho-clamd -c freshclam`). With calls, call between two browsers in different networks,
   once more with one of them behind a firewall that lets only HTTPS through, and share a screen: the first call uses
   the media ports, the second TURN over TLS (Calls).
5. Check the backup right away instead of waiting for the first night: a full backup, a sync of the files and the
   restore check.

   ```sh
   kubectl apply -f - <<'EOF'
   apiVersion: postgresql.cnpg.io/v1
   kind: Backup
   metadata:
     name: nacho-postgres-first
   spec:
     cluster: { name: nacho-postgres }
     method: plugin
     pluginConfiguration: { name: barman-cloud.cloudnative-pg.io }
   EOF
   kubectl wait backup/nacho-postgres-first --for=jsonpath='{.status.phase}'=completed --timeout=10m
   kubectl create job --from=cronjob/nacho-backup-files nacho-backup-files-first
   kubectl create job --from=cronjob/nacho-restore-check nacho-restore-check-first
   kubectl wait job/nacho-restore-check-first --for=condition=complete --timeout=1h
   ```

   Every later full backup made this way needs a name of its own: `kubectl apply` does not repeat one that exists.

   With `backup.offsite.enabled`, likewise `cronjob/nacho-backup-offsite`, once the full backup is there: until then
   every hourly run fails, and `NachoBackupJobFailed` fires. Its log must not contain `WARNING`:

   ```sh
   kubectl create job --from=cronjob/nacho-backup-offsite nacho-backup-offsite-first
   kubectl wait job/nacho-backup-offsite-first --for=condition=complete --timeout=1h
   kubectl logs job/nacho-backup-offsite-first
   ```
6. Open the dashboard "Nacho" in Grafana; in Prometheus, the rules of the group `nacho.*` are listed under Alerts.

## Upgrades

An upgrade is a new state of the values (or of the chart) in the repository of the environment; ArgoCD rolls it out.
Releases may be skipped, at the risks named in the specification (7.6): seamless and lossless is only the step to the
next release. The release notes of every release name its contract steps and the jobs they rely on; read those of
every release in between before the upgrade.
The roles switch pod by pod. The first new pod of each role migrates the database, the others wait for it
(`apps/server/internal/migrate`). Schema changes follow expand/contract (4.4), so that the previous build keeps running
with the new schema. Connections to `realtime` move over in a staggered way (5.8), sessions remain. The chart's media
server of calls is the exception: its one pod is replaced, not rolled, so a new version of it or a changed `calls`
setting breaks off the calls that run (Calls).

What to do if the new pods do not become ready, how to go back to the release before, and how to move to a new major
version of PostgreSQL is in the Runbook.

The release that makes the chart's defaults minimal (its release notes say "minimal defaults"; specification 7.6)
needs one precaution from an installation that relied on the defaults: take over the production profile (under
`valueFiles` or as the first `--values`, Getting a release) in the same upgrade; the profile alone renders exactly what
the defaults rendered before. Without it, the upgrade removes backup, ClamAV, NetworkPolicies
and the Traefik middleware for the limit before sign-in, takes the IngressClass `traefik` off the Ingresses (the
cluster's default IngressClass takes over, if it has one), scales every role and Keycloak to one pod, PostgreSQL to
one instance and NATS to one node, and keeps the pods of a distributed file storage on separate nodes only where there
is room (`objectStore.separateNodes: preferred`). The volumes of the backup storage stay.

The release that brings guest access (its release notes say "guest access"; specification 3.3) needs one precaution,
once. The pods of the release before it know the role Guest in the database and none of its rules: an invitation as a
guest that such a pod stores or accepts makes a member, and a guest whom such a pod answers sees the Space as a member
does. Let the rollout of that release finish for `api`, `realtime` and `worker` (`kubectl rollout status
deployment/<name>`) before anybody is invited as a guest or turned into one. The web client takes back an invitation as
a guest that an old pod stored as a member's and says so; it cannot help with the rest. From the release after it on,
there is nothing to observe (specification, section 9).

The release that brings shared channels (its release notes say "shared channels"; specification 3.27) needs the same
precaution, once. The pods of the release before it know nothing of a link between two Spaces: a message sent or
changed through such a pod is not copied into the other Space until somebody touches it again through a new pod (an
edit, a reaction, a reply), such a pod shows the people of the other Space as people, and it answers the new routes with
`404 not_found`. Let the rollout of that release finish for `api` and `worker` before anybody shares a channel. A
`worker` of the release before it takes jobs of the new kinds as well, fails them as unknown and logs that; the queue
tries them again later, until a new `worker` takes them. A new name or picture of an account queues such a job for every
Space of the account, so these failures show up during the rollout even where nobody shares a channel.

The release that sets the database connections of every role (its release notes say "database connections";
specification 7.1) needs a look at the number of pods before the upgrade. Until then, a pool had as many connections as
its node has CPUs, but at least four.

- With the bundled PostgreSQL, the chart refuses values with more pods than `postgres.maxConnections` allows, and
  names the number that is needed. The defaults of both profiles pass, and the production profile also with
  autoscaling of every role up to the default of six pods. With autoscaling on the minimal defaults, raise
  `postgres.maxConnections` first. The upgrade sets `max_connections`, for which CloudNativePG restarts PostgreSQL
  once, with a standby too. Before that, it waits up to three minutes for the connections to end. During this time the
  running pods work with the connections they have, but nobody gets a new one: requests that need one fail, and new
  pods wait in their init container. Upgrade at a quiet time; with `--wait`, give Helm more than its five minutes
  (`--timeout 15m`).
- With an external PostgreSQL, calculate what the pods can need ("Database connections") and raise `max_connections`
  before the upgrade. A PgBouncer in between has to know the new settings first ("External data stores"), or the
  migration of the new pods cannot connect and the rollout stops there.

The release after which uninstalling keeps the data (its release notes say "uninstalling"; specification 7.1) protects
an installation only once it has been rolled out: upgrade under the old name, and rename, prune or uninstall only
afterwards. The volumes of the file storage and of the backup storage need a step by hand. ArgoCD deletes them with
their StatefulSets if it tracks resources by the label `app.kubernetes.io/instance`, its default before version 3, so
the release puts an annotation on them, which Kubernetes gives only to new volumes. Give it to the existing ones, with
Helm too, in case ArgoCD takes over later:

```sh
kubectl annotate pvc --selector 'app.kubernetes.io/component in (object-store,backup-store)' --overwrite \
  argocd.argoproj.io/sync-options=Prune=false,Delete=false
```

With Helm, that is all. With ArgoCD, also when it takes over an installation from before only later, the sync fails
otherwise: Kubernetes refuses the annotation on a StatefulSet that exists (`updates to statefulset spec for fields other
than … are forbidden`). Suspend the automatic sync, remove the StatefulSets without their pods, and sync with the new
release:

```sh
kubectl delete statefulset nacho-object-store nacho-backup-store --cascade=orphan --ignore-not-found
```

The release that removes deleted Spaces in batches (its release notes say "removal of a Space"; specification 5.9)
changes `spaces` and `messages` and then builds four indexes while the previous build keeps running.

- The first part needs each of the two tables for a moment, like most migrations. Something that reads them for long, such
  as a `pg_dump`, keeps it from that: it gives up after `postgres.migrationLockTimeoutSeconds`, and requests to the table
  wait for as long. Do not upgrade while a dump runs.
- Requests go on while the indexes are built, but a build waits for every transaction in the database that began before
  it: a dump again, or a pod of the previous release that starts in that moment. After a minute (twenty times
  `postgres.migrationLockTimeoutSeconds`) it gives up.
- Either way the init container ends with `canceling statement due to lock timeout`, Kubernetes starts it again, and it
  goes on where it was: the rollout goes through by itself once that transaction has ended.
- A `worker` of the release before removes Spaces the way it did, also one whose removal has begun. From 0.43.0 on, it
  takes the new jobs `space_removal` as well, fails them as unknown and logs that; the queue tries them again later,
  until a new `worker` takes them, and `space_purge` queues one that was given up again within the hour. An older one
  leaves them alone. Nothing needs to be observed for that.

The release that brings buttons in messages (its release notes say "buttons"; specification 3.7, 3.25) runs their jobs
in a queue of its own, `buttons`, which a `worker` of the release before does not work: a choice, an expiry or a closing
made during the rollout waits there for a new `worker`, and the run that waits for it goes on then. Nothing needs to be
observed for that. A pod of the release before still shows messages without their buttons and deletes a message without
them; let the rollout of `api` finish before a workflow with a step "Send a message with buttons" is published, or a run
whose message such a pod deletes waits until its buttons expire (specification, section 9).

The release that brings workflows starting on a message with a keyword, a reaction or a person joining (its release
notes say "workflow triggers"; specification 3.25) runs the job that starts them in a queue of its own, `triggers`, which
a `worker` of the release before does not work: what happens in a channel during the rollout waits there for a new
`worker` and starts its workflows then. A change that an `api` pod of the release before takes starts no workflow, and a
run that such a `worker` takes up is put off for five minutes; let the rollout finish before such a workflow is published
(specification, section 9).

The release that brings the workflow steps that wait, continue only if, react and add to a channel (its release notes
say "workflow steps that wait"; specification 3.25) needs a precaution as well. A `worker` of the release before works
the queue `triggers` too, and for a workflow that has one of these steps it starts no run: what happened in the channel
is done for it, and nothing starts that run later, also not a run that joining by such a step would have started. Let
the rollout of `api` and `worker` finish (`kubectl rollout status deployment/<name>`) before a workflow that starts on a
message, a reaction or a person joining gets one of these steps, by publishing it or by saving it while it is published.
A rollback to the release before has the same effect for as long as it lasts. A workflow with one of these steps that
starts by hand does not start through an `api` pod of the release before (`500 internal`); during the rollout, starting
it again may reach a new pod. A run with one of these steps that a `worker` of the release before takes up is put off
for five minutes, also at the end of a wait, and goes on with a new `worker` (specification, section 9).

The release that brings the workflow step "Send a web request" (its release notes say "a signed web request";
specification 3.25) needs the same precaution. A `worker` of the release before starts no run of a workflow with this
step on what happens in a channel, and nothing starts that run later. Let the rollout of `api` and `worker` finish before
a workflow that starts on a message, a reaction or a person joining gets this step, by publishing it or by saving it
while it is published; a rollback to the release before has the same effect for as long as it lasts. Such a workflow
that starts by hand does not start through an `api` pod of the release before (`500 internal`). The calls wait in the
queue `workflow_requests` for a `worker` of the new release, and a run that a `worker` of the release before takes up is
put off for five minutes (specification, section 9).

The release that brings workflows starting on a schedule (its release notes say "workflows start on a schedule";
specification 3.25) runs the job of a schedule, `workflow_schedule`, in the queue `workflows`, which a `worker` of the
release before works as well. Such a `worker` fails the job as unknown and logs that ("Unhandled job kind"); the queue
tries it again later, one of its 25 attempts, with pauses that grow from seconds to hours (the fifth try about 16
minutes after the time it was due, then 38 and 78 minutes, 2.4 and 4.3 hours), until a new `worker` takes it. A time
that comes due during the rollout therefore runs at the first try after the rollout has finished: a rollout of an hour
can delay it by over an hour, and after a rollback of some days the schedule goes on only at its next try, up to a day
or more after rolling forward again. A run that a schedule started and such a `worker` takes up is put off for five
minutes. An `api` pod of the release before refuses a schedule when saving or publishing, and one that unpublishes or
removes such a workflow leaves its job, which then ends the schedule itself. A rollback that lasts for weeks can use up
the attempts of a job: the queue then discards it while the workflow still shows its time as the next run, and nothing
runs until the workflow is planned anew, by making it a draft and publishing it again or by saving it with another time
or time zone. The same happens to a job that is stuck as running during a rollback when a leader of the release before,
which does not know the kind, rescues it, and to a job whose `worker` is killed during its last attempt (specification,
section 9).

The release that brings forms (its release notes say "forms"; specification 3.7, 3.25) needs a precaution as well. A
pod of the release before it does not know the step "Collect answers in a form": it refuses to save a workflow with
one, and answers the routes of a form with `404 not_found`. It shows the button of a form as an ordinary button, and a
click there decides the form without answers: the run that waits for it ends as cancelled. Let the rollout of `api`
finish before a workflow with a step "Collect answers in a form" is published, or before such a step is saved into a
workflow that is published already. A `worker` of the release before it
leaves every run of such a workflow to a new `worker`, as it does with every step it does not know, but it starts no
such workflow on a message, a reaction or a person joining: what happens in a channel while it takes the job starts no
run of it. It puts the job of a schedule of such a workflow off until a new `worker` takes it, and an `api` pod of the
release before answers a call of the address of such a workflow with `500 internal`. A `worker` of the release before
can fail a run whose step sends into a channel that a variable holds (`invalid`), which this release allows, also
without a form. Let the rollout of `api` and `worker` finish before a workflow with a form starts by itself, and before
a step is set to send to such a variable, such as `trigger.channel`. A run cancelled through a pod of the release before
it leaves the answers of a form sent just before at the message, and so does a workflow removed while a `worker` of the
release before closes its forms (specification, section 9).

The release that brings workflow branches (its release notes say "workflow branches"; specification 3.25) needs the
same precaution. A `worker` of the release before starts no run of a workflow with a step "Branch" on what happens in a
channel, and nothing starts that run later. It puts the job of a schedule of such a workflow off until a new `worker`
takes it, and an `api` pod of the release before answers a call of the address of such a workflow with
`500 internal`. Let the rollout of `api` and `worker` finish (`kubectl rollout status deployment/<name>`) before a
workflow that starts by itself (on a message, a reaction, a person joining, a schedule or the call of its address) gets
such a step, by publishing it or by saving it while it is published. A rollback to the release before has the same
effect for as long as it lasts. A workflow with such a step that starts by hand does not start through an `api` pod of
the release before (`500 internal`); during the rollout, starting it again may reach a new pod. A run with such a step
that a `worker` of the release before takes up is put off for five minutes, also after a choice, the answers of a form
or at the end of a wait inside a branch, and goes on with a new `worker` (specification, section 9).

The release that brings the emoji of a Space (its release notes say "emoji of a Space"; specification 3.28) needs a
precaution as well, once. An `api` pod of the release before answers the new routes with `404 not_found`, refuses a
reaction with an emoji of the Space as no emoji, and stores a message with one without noting its use: once that emoji is
removed, such a message shows the emoji as text, and the cleanup does not keep the emoji for it. Let the rollout of `api`
finish (`kubectl rollout status deployment/<name>`) before anybody adds emoji. A `worker` of the release before that
takes the new daily job `emoji_cleanup` fails it as unknown and logs that; the queue tries it again until a new `worker`
takes it, and nothing waits for it (specification, section 9).

The release that brings animated emoji (its release notes say "animated emoji of a Space"; specification 3.28) needs the
same precaution. An `api` pod of the release before keeps only the first frame of an animated GIF: that emoji stands
still for good and has to be removed and added again. Let the rollout of `api` finish before anybody adds one. An
animated emoji that was added through a new pod stands still where a pod of the release before answers, at the latest
until the page is loaded again after the rollout (specification, section 9).

The release that backs up the files every hour (its release notes say "back up files every hour"; specification 7.4,
v0.98) raises `NachoBackupOverdue` once, if it is rolled out more than about two hours after the last nightly sync: the
alert measures by the new schedule at once, and the first run comes only at minute 45. The alert ends with that run, or
right away with one by hand after the upgrade
(`kubectl create job --from=cronjob/nacho-backup-files nacho-backup-files-manual`).

The release that brings the built-in sign-in (its release notes say "built-in sign-in"; specification 5.3) removes the
bundled Keycloak in the same step and asks more of the upgrade than any other: Upgrading to the built-in sign-in, below.

The release that brings connected applications (its release notes say "connected applications"; specification 3.30)
switches them on: `mcp.enabled` is `true` by default. That gives no application access to anything, because every Space
stays closed until an owner opens it. Without anybody opening one, `/mcp`, `/auth/authorize`, `/auth/token`,
`/auth/revoke` and `/.well-known/oauth-…` answer, the profile names the address, and `api` calls the host an application
introduces itself with as soon as somebody who is signed in begins to connect one, through `outbound` (Link
previews), also in an installation that has `outboundIntegrations.enabled` and `linkPreviews.enabled` off. To keep all
of it away, set `mcp.enabled: false` in the same upgrade. Let the rollout of `api` finish (`kubectl rollout status
deployment/nacho-api`) before an owner opens a Space: a pod of the release before does not know the setting, so that a
change of it through such a pod is lost although the form says it was saved, and an attempt to connect that reaches one
ends with "This request is no longer valid" (specification, section 9).

The release that lets connected applications write (its release notes say "via"; specification 3.30, v0.81) asks for the
same patience once more: let `api` and `worker` finish the rollout before anybody allows an application to write.
Meanwhile a `worker` of the release before sends what an application scheduled, and copies what it wrote into a shared
channel, without the mark "via …" and with link previews (specification, section 9). An application that was allowed to
write in a release before this one does so as soon as a new `api` pod answers it.

The release that makes the bundled NATS ask for credentials (its release notes say "NATS credentials"; specification
5.8) can cost the live delivery a pause. Its pods sign in with the Secret `nacho-nats`; those of the release before it
connect without credentials, and once NATS has refused them twice, they give up until they are replaced. Without a pause
for them, it takes two steps, with ArgoCD two commits:

1. Upgrade with `nats.credentials.required: false`. The new pods sign in, and NATS still lets everybody in, so that the
   old ones keep their connection. Wait for the rollout of all three roles (`kubectl rollout status
   deployment/<name>`).
2. Take the value out again. NATS restarts and from then on refuses whoever has no credentials. With three nodes, those
   that have restarted log `authentication error` for the others (`rid:`) until these have restarted too; the cluster
   stays whole meanwhile.

In one step, the upgrade works as well: from the restart of NATS until the last old pod is gone, people whose browser is
connected to an old pod of `realtime` hear nothing new, and nobody hears live of what an old pod of `api` or `worker`
stores. Nothing stored is lost; a browser catches up when its pod goes and it connects to a new one, or when it is
reloaded. Either way NATS restarts, in the first step because its monitoring port moves into the pod: a single node
interrupts live delivery for up to half a minute, three restart one after the other.

- With External Secrets or with `secrets.generate: false`, create the Secret, or its entry in OpenBao, before the
  upgrade (Secrets). Without it, NATS and the new pods wait with `CreateContainerConfigError`.
- Whoever read the monitoring port of NATS (8222) from another pod takes the exporter of the subchart instead
  (`nats.promExporter.enabled`), which the NetworkPolicies open to Prometheus.
- An external NATS without credentials keeps working as before: `externalNats.auth` is `none` by default. If
  `externalNats.url` holds a user and a password, the chart now refuses to render: create the Secret `nacho-nats` with
  `username` and `password`, take them out of the address and set `externalNats.auth: password` in the same upgrade.
  A token in the address (`nats://<token>@…`) has no counterpart, and NATS takes either a token or users: let it ask for
  nothing first, upgrade with `externalNats.auth: password`, and then give it the user.
- Values with a list of their own under `nats.container.patch` need the entry with `nacho.natsProbesPatch` from
  `.infra/values.yaml` in it: without it, the probes keep a second way to ask, Kubernetes refuses the StatefulSet, and
  the upgrade fails.

The release that brings the brake per IP address (its release notes say "brake failures before sign-in"; specification
5.3) keeps every password valid and needs nothing at once. Until `api.trustedProxies` names the proxies in front of
`api`, it refuses no address, and after too many failures the sign-in of everybody waits two seconds: count them and set
the number (The brake per IP address).

The release that brings passkeys (its release notes say "passkeys"; specification 5.3, v0.101) needs no change of the
values. Unless it is the same one that brings the built-in sign-in, let the rollout of `api` finish before you tell
people about passkeys: a pod of the release before knows none, asks an account whose only second factor is a passkey for
its password alone, and removes the recovery codes with the one-time codes although a passkey needs them
(specification, section 9). The same holds for as long as you go back to the release before.

The release that lets a reply in a thread also go to the channel (specification 3.8) needs no change of the values.
Its migration `00069` builds an index and reads all messages once for it: the pods that run keep working meanwhile, the
new ones wait until it is done. A pod of the release before that starts at the same moment holds the build up; it gives
way after a minute and starts over by itself. Until the rollout of `api` and `worker` has finished, a reply that an old
pod takes stays in the thread although its author wanted it in the channel as well (specification, section 9).

The release that lets people save messages with a reminder (specification 3.31) needs no change of the values. Its
migration `00072` builds the wider key of `notifications` and reads that table once for it, which waits and gives way as
that of `00069` does. Reminders are jobs that a `worker` of the release before does not know: during the rollout they come
minutes late, and if you go back to that release for more than about an hour, the reminders due in the meantime are not
signalled any more. The saved messages stay, and after the next upgrade those whose time has passed count as due
(specification, section 9).

The release that brings forwarding a message (its release notes say "forward a message"; specification 3.32)
copies files and clears copies in a queue of its own, `forwards`, which a `worker` of the release before does not work:
files forwarded during the rollout are copied by the first new `worker`. The hourly job `forwards_sweep` runs in
`maintenance`, where a `worker` of the release before can take it: it fails the job as unknown and logs that ("Unhandled
job kind"), and the queue tries it again later, until a new `worker` takes it. Until the rollout of `api` has finished,
a message forwarded through an old pod arrives with its comment alone, and an old pod shows a forwarded message without
what it forwards, with the copied files as if whoever forwarded had attached them. If an original is deleted through an
old pod, old pods serve the files of its copies until the first hourly `forwards_sweep` of a new `worker`; new pods do
not (specification, section 9). The default pool of `worker` grows from 35 to 36 connections: with an external
PostgreSQL whose `max_connections` was set to exactly what the formula gives, raise it by one per `worker` pod, the one
a rollout adds included (Database connections). An installation that sets `worker.database.poolSize` itself adds one to
it; otherwise `worker` says at its start that its pool is smaller than its queues need.

The release that brings the activity (its release notes say "the activity"; specification 3.14) needs no change of the
values. Its migration `00079` builds two indexes and reads all reactions and all notifications for them, while the pods
that run keep working; it waits and gives way as that of `00069` does. The reactions of the last 30 days that were there
before appear in the activity once the job `reaction_keys` of a new `worker` has run, usually within minutes of its
start; it takes at most 100 Spaces per run, one run every 15 minutes, so an installation with more waits longer
(specification, section 9).

The release that brings links below a conversation's header and the list of its files (its release notes say "links below
a conversation's header"; specification 3.33) needs no change of the values. Its migration `00081` builds an index and
reads the table of files once for it, which waits and gives way as that of `00069` does. Until the rollout of `api` has
finished, a conversation can show no links and the list of files an error, because a pod of the release before knows
neither (specification, section 9).

The release that sorts the search by relevance (#263; its release notes say "sort the search by relevance") needs no
change of the values. Its migration `00088` builds an index and reads the search index once for it, which waits and gives
way as that of `00069` does. "Only messages with a link" finds the messages from before the upgrade only after `worker`
has looked at them: 50,000 messages per Space every 15 minutes, so about five hours for a million, and at most 100 Spaces
per run, so an installation with more waits longer. Everything else of the search is complete at once. How far it is:
`select count(*) from message_search where has_link is null`. Until the rollout of `api` has finished, an old pod ignores
the order and the new filters. If a message is edited, or the original of a forwarded one deleted, through a pod of the
release before, during the rollout or after going back to it, the message may keep a wrong mark for that filter until it
is edited again through a new pod (specification, section 9).


The release that brings retention (its release notes say "delete messages after a period"; specification 3.35) needs no
change of the values, and deletes nothing by itself: every Space keeps its messages forever until an owner sets a period,
and the first one applies seven days later. Its migration `00090` builds two indexes and reads all messages for them,
which waits and gives way as that of `00069` does. Until the rollout of `api` has finished, setting a period can fail.
If you go back to the release before, nothing is deleted any more while the periods stay in the database, and the next
upgrade deletes at once what came due meanwhile (specification, section 9). To see before that upgrade what applies:
`select slug, channel_retention_days, channel_retention_from, direct_retention_days, direct_retention_from from spaces where channel_retention_days is not null or direct_retention_days is not null`,
and for single channels
`select space_id, name, retention_own, retention_days, retention_from from conversations where retention_own or retention_from is not null`:
one without a period of its own takes that of its Space from `retention_from` on.

The release that brings the import from Slack (its release notes say "import the public channels of a Slack workspace";
specification 3.34) runs it in a queue of its own, `imports`, which a `worker` of the release before does not work: an
import started during the rollout waits for the first new `worker`. The hourly job `import_cleanup` runs in
`maintenance`, where a `worker` of the release before can take it: it fails the job as unknown and logs that ("Unhandled
job kind"), and the queue tries it again later. Its migration `00092` adds tables and columns and reads no existing row.
The default pool of `worker` grows from 36 to 37 connections: with an external PostgreSQL whose `max_connections` was set
to exactly what the formula gives, raise it by one per `worker` pod, the one a rollout adds included (Database
connections). An installation that sets `worker.database.poolSize` itself adds one to it. Exports of up to 1 GiB go
through the Ingress to the object storage: a controller that limits the size of a request, or the time it may take, needs
room for them (Requirements). If you go back to the release before while an import runs, it stands still, with its
channels hidden, and goes on after the next upgrade, or fails once its export is seven days old.

The release that notifies people about keywords of their own (its release notes say "be notified about keywords of one's
own"; specification 3.14) needs no change of the values. Its migration `00095` creates a table and adds a column to
`notifications`; it reads nothing and holds that table for a moment only. Until the rollout of `worker` has finished, a
message that an old pod handles notifies nobody because of a keyword, and that is not made up for later (specification,
section 9).

The release in which the web client reports its errors (its release notes say "errors of the web client"; specification
4.4) switches that on: from then on browsers send the errors of the client to `api`, without content, and `api` answers
`/api/v1/client-errors` and `/api/v1/csp-reports` without a session and writes a line per report. With Traefik, both get
the limit per IP address before sign-in (`signInRateLimit`); with another controller, set it up there in the same
upgrade. To keep all of it away, set `clientErrorReports.enabled: false`: Errors of the web client, below.

From the release with thumbnails for lossless and animated WebP on (specification 3.11), each `worker` pod sets 256 MiB of
its memory aside for the process that decodes them, and the Go runtime of `worker` keeps below nine tenths of the rest
(specification 7.1). The chart raises the request of `worker` from 128 to 384 MiB and the limit from 512 to 768 MiB, so
that `worker` keeps what it had. An installation that sets `worker.resources` itself adds 256 MiB to both; otherwise
`worker` and the decoder share the old limit. Below 512 MiB, `worker` keeps nine tenths of half the limit for its
runtime and warns at its start: "the memory limit leaves worker little beside the decoder of images". Images released
before that release keep their state: nothing makes thumbnails for them afterwards. The same holds for an image whose
job an old `worker` pod takes while the rollout runs, and for a job that waits during a rollback: such a pod finishes
it without a thumbnail. Let the rollout of `worker` finish (`kubectl rollout status deployment/<name>`) before relying
on thumbnails of such images.

The release that bounds what a Space occupies (its release notes say "deleted files included"; specification 3.11) counts the
files deleted in the last 30 days from the first moment on. A Space that has deleted much in that time can be beyond the
bound at once: nobody uploads anything there until enough of it has been removed for good, and the settings of the Space
show when that is, or give it more room ("Sizing"). Nothing is lost, and nothing needs to be done for the others. Which
Spaces that can concern, asked in the primary before the upgrade (`kubectl exec -it <pod> -c postgres -- psql nacho`); no
rows, no Space:

```sql
select s.slug, pg_size_pretty(sum(f.size)) as occupied, pg_size_pretty(2 * s.file_quota::numeric) as bound
from files f join spaces s on s.id = f.space_id
group by s.id
having sum(f.size) > 2 * s.file_quota::numeric;
```

The sum includes files that were announced and never uploaded; those stop counting within about an hour of the upgrade.
While the rollout runs, a pod of the release before still takes uploads beyond the bound.

The release that brings audio and video clips (its release notes say "clips"; specification 3.7, 3.11) hands out audio
and video to be played on the file host, and pictures as before. It therefore wants the header `X-Content-Type-Options:
nosniff` there. For the chart's own object storage, the chart adds it with Traefik and `signInRateLimit.enabled`;
otherwise see `fileHost.nosniff` under Existing clusters. An object storage of your own that browsers reach past the
routes of the chart has to send it itself (External data stores).

From the release on that gives the jobs that clean up a queue of their own (specification v0.96, 5.9), `worker` works them
in the queue `maintenance`. The upgrade needs nothing. After a rollback to a release before it, nobody works that queue:
the periodic jobs come again by themselves in `default`, but the removal of a deleted channel and that of the files of a
deleted Space wait until the next upgrade. To have them done before that, move them as the owner of the database, once
the rollout of the older `worker` has finished:
`UPDATE river.river_job SET queue = 'default' WHERE queue = 'maintenance' AND kind <> 'space_removal' AND state IN ('available', 'scheduled', 'retryable');`
(the older `worker` does not know `space_removal` and removes such a Space by its own `space_purge`).

From the release on that keeps stored workflows apart from today's limits (specification v0.107, 3.25), a workflow that
a later release wrote with a trigger or a step this one does not know shows "Needs a newer version" in its list, during a
rollout and after going back a release. It starts nothing and stays as it is; its schedule and the runs under way are
tried again every five minutes and go on by themselves once a pod of the later release takes them. What happened in a
channel meanwhile starts nothing later. `nacho_workflow_unknown_definitions_total` counts by `by` what met such a
workflow, and the log names its ID and the kind ("workflow holds what this version does not know"). If the number keeps
rising after a rollout, a pod of the release before is still running, or the installation went back a release: roll
forward again, or have whoever manages the workflow remove it. Calls from outside to the address of such a workflow get
`503` and count for the alert `NachoServerErrors`.

The release that lets people join a Space through the domain of their address (issue #270; specification 3.36) needs no
change of the values. Its migration `00098` builds an index and reads `accounts` once for it, which waits and gives way
as that of `00069` does. The pods look records up through the name servers of the cluster, so these have to resolve
public names: Domains of a Space, above. During the rollout, "Domains" in the settings of a Space can show an error with
"Try again", and a `worker` of the release before lets the new job `space_domain_check` fail as unknown; the next one
comes ten minutes later. If you go back to that release, no domain lets anybody in and none is checked; whoever has
joined stays a member. After the next upgrade, a record that was missing before counts as missing all that time
(specification, section 9).

The release that brings the profile card (issue #259; specification 3.3) needs no change of the values. Its migration
`00100` adds two columns to `memberships` and one to `accounts`; it reads neither table and holds each for a moment only.
From then on the members of a Space see each other's local time, which follows from the time zone of the account:
whoever does not want that switches it off in their profile ("Show others my local time"). Whoever runs the installation
may want to tell people so before the upgrade. During the rollout, a pod of the release before accepts a title, a phone
number and that switch without keeping them, and shows none of them (specification, section 9).

From the release on that names the chart's images by digest (specification 7.6, v0.93), a mirror under `imageRegistry` has
to hold them under the same digests; Existing clusters, above, says how, and what to set for one that does not. Check it
before the upgrade. The pods of the data stores restart once, although their images stay the same, PostgreSQL's included.

A new PostgreSQL image can bring a new version of ICU. PostgreSQL then writes a warning to the log for every list sorted
by name: `collation "name_order" has version mismatch`. No index depends on this collation (specification 5.6); it is
enough to update the version as the owner of the database: `ALTER COLLATION name_order REFRESH VERSION;`. Until then,
the lists sort by the rules of the new version.

`objectStore.replicas` applies from the first installation on (specification 7.1). Switching from one pod to a
distributed setup means moving the files, while the app stands still: suspend the automatic sync of ArgoCD (as under
"The database is wrong or lost"), follow the steps for a file storage whose StorageClass cannot expand (Runbook, A
volume is full), but roll out with `replicas: 4` instead of a new size, and let ArgoCD sync by itself again. On start,
every pod of a distributed setup warns with `Detected multi-drive local set host failure risk`; RustFS reports this for
every distributed setup, it says nothing about its layout.

During a rollout, browsers of both builds keep loading the web client: before a new `api` pod reports ready, it puts the
files of its build into the object storage under `web/`, and every pod answers a request for a file of the other build
from there (specification 5.12). A new pod reports ready after 30 seconds even if its files are not all there yet,
whether the object storage is down, slow or refuses the uploads; until they are, a browser that gets the page from it
and its scripts from an old pod sees a blank page, as before. A failed attempt shows in its log ("files of the web
client are not in the object store yet", at most once a minute), and the result in `nacho_web_assets_fallback_total` of
the old pods: `result="missing"` counts the requests for a file that no list of the object storage named,
`result="error"` those for which it could not be listed or read, a bucket that is not there included; both are `404` for
the browser, and a rise of either during a rollout means browsers that do not get their files. A pod keeps no such
answer: it lists again for the next request, at most once a second, and finds a file as soon as it has arrived. The
files lie under `web/assets/<period>/`, in periods of 30 days, and a period goes 90 days after it ended: the files of a
build stay for at least 90 and at most about 120 days after a pod of it last published them, which a running pod does
every hour; a tab that has not been reloaded for longer no longer finds its chunks, and counts as `missing`. Whatever
comes, an `api` pod reads at most 8 of these files at a time from the object storage and lists them at most once a
second, with one request per thousand files.

### Upgrading to the built-in sign-in

The release that brings the built-in sign-in removes the bundled Keycloak in one step: phases 1 to 5 of #155 reach
installations together (specification 5.3). What follows is what its release notes say (proposed).

- Sign-in is interrupted during the rollout. Every session through Keycloak ends, the desktop app's copies included
  (migration `00054`), and everybody signs in again; a session that a pod of the previous release opens during the
  rollout ends at its first renewal.
- Passwords do not move over from Keycloak. People with an account set a password through "Forgot your password?" on
  Nacho's sign-in page, with the address of their account, or sign in through Google or Microsoft once these are
  configured (below).
- Remove from the environment's values what the chart no longer knows, or its values schema refuses the upgrade:
  `keycloak`, `image.keycloak`, `image.keycloakConfigCli`, `hosts.auth`, `ingress.hostAnnotations.auth`,
  `ingress.tlsSecrets.auth`, `secrets.keycloakAdmin` and `secrets.dbKeycloak`.
- Google and Microsoft: configure them under `signIn.google` and `signIn.microsoft` (Identity providers), with their
  secrets `googleClientSecret` and `microsoftClientSecret` in `secrets.identityProviders` as before. Their redirect
  address changes at Google and at Microsoft to `https://<app host>/auth/callback/google` (and
  `/auth/callback/microsoft`).
- Platform admins: Keycloak's realm role `platform-admin` no longer counts. List them in `platformAdmins` before the
  upgrade (Settings of the installation); the values schema already refuses `spaces.creation: platform-admins` with an
  empty list.
- Two accounts that carry one address stop the migration until the pair is settled (Two accounts with one address).
  Look for them before the upgrade, with Keycloak still there to ask, as the user `postgres` in the database `nacho`:

  ```sql
  select lower(email), array_agg(id) from accounts
  where deleted_at is null and email <> '' group by 1 having count(*) > 1;
  ```
- A deletion of an account that the previous release began finishes without deleting the user at Keycloak: whoever
  keeps that Keycloak deletes such users there.
- A sign-out that the previous release had not yet passed on to Keycloak (its job waits for a next attempt) is dropped:
  `worker` cancels such jobs. Where Keycloak stays as a provider, that browser's session there lasts until it runs out
  or the person signs out there.
- An installation that keeps its existing Keycloak configures it as a provider in `signIn.providers` (Keycloak as an
  identity provider): a client with the redirect URI `https://<app host>/auth/callback/<id>` and the back-channel
  logout URL `http://<prefix>-api.<namespace>.svc:9090/auth/backchannel-logout/<id>`, `signIn.backchannelFrom` naming
  its namespace (where `keycloak.external.namespaceSelector` did), `followSession: true` and usually `accounts: all`.
  Its client secret goes into `secrets.identityProviders` under the provider's ID before the upgrade (in OpenBao, the
  field of that name in `nacho/nacho-identity-providers`), taken over from the client Nacho used at Keycloak if it is
  the same client: without it, the new pods do not start (`CreateContainerConfigError`). Accounts that exist link at
  their first sign-in through it by their address, under the rules of Identity providers. `task test:install:keycloak`
  rehearses exactly this.

What can go after the upgrade, once nobody intends to roll back to the previous release, which would need it:

- The database `keycloak` and its role. CloudNativePG keeps the database when its `Database` object goes (its default
  `databaseReclaimPolicy: retain`), and a role removed from the managed roles is no longer managed, but not dropped. As
  the user `postgres` in the database `nacho`: `DROP DATABASE keycloak; DROP ROLE keycloak;`. The backups keep it for
  as long as they keep everything else (specification 7.4).
- The host name for Keycloak (`auth.…`) with its DNS entry and its certificate (`nacho-auth-tls`).
- The Secrets of Keycloak that the chart's job generated, `nacho-db-keycloak` and `nacho-keycloak-admin`, which stay
  until deleted (`kubectl delete secret`). With External Secrets, the chart no longer renders their ExternalSecrets, and
  the Secrets go with them; the values stay in OpenBao: delete the entries `nacho/nacho-db-keycloak` and
  `nacho/nacho-keycloak-admin` there, and the fields `NACHO_OIDC_CLIENT_SECRET` and `NACHO_KEYCLOAK_ADMIN_CLIENT_SECRET`
  of `nacho/nacho-app`. A generated `nacho-app` keeps these two fields as well, which nobody reads any more.

## Rotating keys

A generated Secret is changed in place (`kubectl edit secret`, or a new one applied over it); the job never touches it
again. A new value in OpenBao reaches the Secret at the next sync (`externalSecrets.refreshInterval`, one hour) or
immediately with

```sh
kubectl annotate externalsecret nacho-app force-sync="$(date +%s)" --overwrite
```

and reaches the pods only at their next start (`kubectl rollout restart deployment/<name>`). For each secret:

- `NACHO_SECRET_KEYS`: in three releases, because during a rollout pods of both versions run side by side (5.3). First
  add the new key at the end of the list, then move it to the front, and remove the old one only after 30 days; removing
  it earlier signs out everyone whose token is still encrypted with it. The secrets of custom slash commands are never
  sealed anew: every command created before the new key moved to the front fails once the old key is gone, until
  whoever manages it removes it and creates it again, and gives its system the new secret. Keep the old key as long
  as such commands are in use. The same holds for the secrets of event subscriptions, except that "New secret" seals a
  subscription's secret anew with the first key; until then, its calls fail and count toward disabling it. The secret
  of a workflow's web requests behaves like that of a subscription: its calls fail with `request_failed` until
  whoever manages the workflow gives it a new secret in the editor and hands that to its systems. Every
  sign-in with a one-time code seals the account's secret anew with the first key; an account
  that signed in with no code during the 30 days gets its codes refused afterwards and signs in with a recovery code,
  then sets the one-time codes up again (or you remove them for it). A browser in which nobody signed in with
  a password since the new key moved to the front is no longer known to its accounts once the old key is gone; its
  attempts count toward the lockout of the account until the next sign-in with the password there.
- The client secrets of the identity providers (`secrets.identityProviders`): `api` and `worker` read them at their
  start. Where a provider accepts two secrets at once, add the new one there, put it into the Secret, restart both
  roles and only then remove the old one; otherwise sign-ins through the provider, and the renewals of the sessions it
  follows, fail until both sides hold the new one.
- `vapidPrivateKey`: with a new key, every browser loses its subscription and subscribes again the next time the
  application is opened (7.1). Rotate only if the old one has become known.
- `cryptPassword` and `cryptSalt`: never rotate. The copy outside the cluster is encrypted with them; a new value would
  make it unreadable. If it must be done, create a new target with new keys and delete the old one only once the new one
  covers 30 days.
- `apiKey` and `apiSecret` of `nacho-calls`: `api`, `worker` and the chart's media server read them at their start.
  Restart the three together (`kubectl rollout restart deployment/nacho-livekit deployment/nacho-api
  deployment/nacho-worker`); until all run with the new pair, joins and the media server's reports fail, and the
  restart of the media server breaks off the calls that run (Calls). With an existing media server, add the new pair
  to its keys and its webhook first and remove the old one only after the restart.
- `password` and `routePassword` of `nacho-nats`: NATS and the roles read them at their start. Without a pause, as in the
  upgrade that brought them: roll out `nats.credentials.required: false`, so that NATS lets everybody in; change the
  Secret and restart the roles (`kubectl rollout restart deployment/nacho-api deployment/nacho-realtime
  deployment/nacho-worker`); once they have been rolled out, take the value out again, which restarts NATS with the new
  passwords. Meanwhile the NetworkPolicies alone keep others out. If the old password has become known, change the
  Secret and then replace every pod of NATS at once, and the roles with them:

  ```sh
  kubectl delete pod --selector app.kubernetes.io/name=nats,app.kubernetes.io/instance=nacho
  kubectl rollout restart deployment/nacho-api deployment/nacho-realtime deployment/nacho-worker
  ```

  Live delivery pauses until all run with the new one; a pod that NATS refuses in between keeps trying. Do not restart
  the StatefulSet instead (`kubectl rollout restart`): it replaces one node after the other, and the first of three has
  another `routePassword` than the two that are left, never becomes ready and holds up the rest. The same happens to a
  node that restarts for another reason once the Secret has changed, so do not leave it at that. With an external NATS,
  let it take both users for the time in which the roles restart.
- Database passwords: CloudNativePG sets that of `nacho_app` from its Secret as soon as it changes; afterwards restart
  the roles. This has not been rehearsed yet.

## Alerts

Every alert says in its description what it means; this section says where to look first. `critical` wakes someone up,
`warning` belongs to the next working day, `info` only goes on the dashboard (4.4). Nacho's logs are JSON, with
`requestId` per request and `traceId` if the request has a trace; with the `traceId`, Grafana finds the trace in Tempo.

| Alert | First |
|---|---|
| NachoDeploymentUnavailable | `kubectl describe deployment/<name>` and the events of the pods. For `nacho-clamd`, the logs of `freshclam`: without signatures that are at most two days old, `clamd` does not report ready. For `nacho-livekit`, its log: an invalid setting stops it at the start; calls break off while it is gone |
| NachoRolloutStuck | `kubectl get pods` and `kubectl describe pod/<new pod>`. In `Init:…`, the log of the migration: A migration failed or hangs (Runbook). In `ImagePullBackOff` or `CreateContainerConfigError`, the events name the image or the Secret that is missing. `Pending`: no node has room. In `CrashLoopBackOff` of the role itself, its log names the setting it refuses. The pods of the release before keep running until this is settled |
| NachoStoreUnavailable, NachoStoreDegraded | `kubectl get pods -l app.kubernetes.io/component=object-store` (or `backup-store`) and the events of the pods. Kubernetes replaces a pod on a failed node only once the node carries the taint `node.kubernetes.io/out-of-service` or has been removed. Whatever a pod of a distributed setup missed, it catches up on by itself after it returns. If its volume lives only on the lost node (node-local StorageClass), the new pod stays `Pending` until the PVC and PV have been deleted (`kubectl delete pvc data-nacho-object-store-<n>`); it then starts with an empty drive, and the distributed setup fills it again |
| NachoMetricsMissing | Is the pod running? Does the NetworkPolicy let Prometheus in (`networkPolicies.monitoring`)? |
| NachoServerErrors | Logs of `api` with the level `ERROR`, and `WARN` for "request ran into a limit of the database" (`503`, "Database connections"); the `requestId` from an error message in the client leads to the request |
| NachoSlowResponses | The traces of the slow route in Tempo show which query takes long; in addition, load and connections of PostgreSQL |
| NachoDatabasePoolBusy | What holds the connections? In the primary (`kubectl exec -it <pod> -c postgres -- psql nacho`): `select pid, application_name, state, wait_event_type, now() - query_start as running, left(query, 80) from pg_stat_activity where application_name like 'nacho-%' order by query_start`. `wait_event_type = 'Lock'`: `pg_blocking_pids(pid)` names who holds it. Slow statements: their traces in Tempo, load and disk of PostgreSQL. If the statements are fast and there are just many, raise `<role>.database.poolSize`, or add pods ("Database connections"). The pods stay in the Service meanwhile (4.4) |
| NachoDatabaseDeadlocks | Nobody has to act at once: Nacho runs such a transaction once more. The log of the role has "a transaction ended in a deadlock and runs once more" at that time, unless it was a single statement of a job or of the job queue, which try again by themselves; an error next to it means that the second run failed as well. The log of PostgreSQL has "deadlock detected" with the statements of both transactions (`kubectl logs <pod> -c postgres`). It is a mistake in Nacho: please report it with these entries |
| NachoRateLimited | Which accounts are being throttled is in the log of `api`. A script, a bug in the client or limits that are too tight (5.7). For the class `sign_in_failures`, somebody is guessing passwords, codes or links before sign-in; the log names no address. The access log of the Ingress controller does, where it is switched on. With `api.trustedProxies` at 0, or too low, it can also be the failures of everybody together (The brake per IP address). For `client_errors` and `stranger_errors`, web clients fail again and again, or somebody sends made-up reports (Errors of the web client) |
| NachoNATSDisconnected, NachoEventsLost | Pods and logs of `nacho-nats`; the roles reconnect on their own. "nats not connected" with `Authorization Violation` in the log of a role: its credentials are not those of NATS; one of the two has not been restarted since the Secret `nacho-nats` changed (Rotating keys) |
| NachoSlowClients | Usually load on `realtime` or poor networks; look at it together with the number of connections |
| NachoRealtimeFull | The pods hold `realtime.maxConnections` connections and autoscaling adds no more: `kubectl get hpa nacho-realtime`. Raise `autoscaling.realtime.maxReplicas`; a higher limit needs more memory (around 120 KB per connection) |
| NachoPresenceFailing | Logs of `realtime`, `worker` and `nacho-nats`: the store is in NATS JetStream (5.8) |
| NachoJobsBehind | Backlog per queue on the dashboard; more `worker` pods help as long as PostgreSQL is not the bottleneck. For the queue `imports`, more Spaces are importing than there are `worker` pods: they take turns, and nothing is wrong as long as their progress goes on |
| NachoJobsNotCounted | Logs of `worker`; usually it cannot reach the database |
| NachoJobsDiscarded | What the job was supposed to do is in 5.9. The table `river.river_job` shows the error of the last attempt (`errors` of the rows with `state = 'discarded'`). If `file_scan` fails with `object does not exist`, the object of a file that is waiting for its scan is missing: restore it from the backup (The file storage is lost); the key is in `files.object_key`. Until then the file stays blocked, `file_cleanup` re-enqueues the scan each time it is given up, and the alert goes silent only once the object is back or the message has been deleted |
| NachoSpaceRemovalOverdue | Which Space, and whether its removal has begun: `select id, purge_at, purge_started_at from spaces where purge_at < now() order by purge_at`. Then its job: `select state, attempt, scheduled_at, errors[cardinality(errors)] from river.river_job where kind = 'space_removal' and args->>'spaceId' = '<id>' order by id desc`. An error there says what holds it up; the job tries again at least every hour by itself, and a job the queue has given up is queued again within the hour. `running` or `available` without an error: the Space is large, and `select count(*) from messages where space_id = '<id>'` falls from one minute to the next. `running` while the number does not fall: the last step, the Space itself, or a `worker` died with it, and the queue takes it up again after eleven minutes. No job at all: `worker` is not running or `space_purge` fails; its log says why. The Space can no longer be restored once `purge_started_at` is set, so there is nothing to save by stopping the job. Never delete the Space by hand: that skips the job that removes its files |
| NachoRetentionOverdue | Messages whose period is over are still there after a day. Which Spaces: `select nacho_spaces_with_expired_messages('00000000-0000-0000-0000-000000000000', 100)`. Then the jobs: `select kind, state, attempt, scheduled_at, args->>'spaceId', errors[cardinality(errors)] from river.river_job where kind in ('retention', 'space_retention') order by id desc limit 20`. An error there says what holds a Space up; the hourly `retention` queues it again. `running` or `available` without an error: a large Space whose first period has just come into effect takes turns of 20 seconds behind the other jobs of the queue `maintenance`, about 100,000 messages in each on a laptop, and `select count(*) from messages where space_id = '<id>'` falls from one minute to the next. No job at all: `worker` is not running, or a `retention` that fails; its log says why. A company relies on this period, so do not wait it out. Never delete the messages by hand: the counters, the open clients and the messages that forward them would not hear of it |
| NachoScansFailing | Logs of `nacho-clamd` and `worker`; new files stay blocked until then |
| NachoMediaRequestsFailing | `participants`, `remove` or `close`: is `nacho-livekit` running, and do `api` and `worker` reach it (`calls.external.apiURL` and that LiveKit's NetworkPolicies with an existing one)? `worker` logs why only at `logLevel: debug`, so as not to write a line per call and minute while the media server is down; failed jobs of `call_leave` and `call_close` are in River's list of the queue `calls`. `event`: the log of `api` names why it refuses the reports; usually the media server signs with another key pair than the one in `secrets.calls`, for example after a rotation without restarting all three (Rotating keys) |
| NachoBackupJobFailed, NachoBackupOverdue | `kubectl logs job/<last job of the CronJob>`; repeat the run with `kubectl create job --from=cronjob/<name> <name>-manual`. If the log of `nacho-backup-offsite` says `REFUSED`, the backup storage in the cluster has lost what the copy outside it still holds: do not repeat the run, look at the storage first (The backup storage was emptied). New backups still reach the target. If `kubectl get cronjobs` shows it as suspended (`SUSPEND True`), no run has failed: re-enable it with `kubectl patch cronjob <name> -p '{"spec":{"suspend":false}}'` |
| NachoRestoreCheckOverdue | Likewise for `nacho-restore-check`. A copy `nacho-restore-copy` that an aborted run left behind is removed by the next run itself at its start; until then it occupies a volume |
| NachoDatabaseBackupOverdue, NachoDatabaseBackupFailed | `kubectl get backups` and the status of the most recent one; logs of the plugin in `cnpg-system`. After the first installation and after a rebuild, Overdue fires until the first full backup exists: trigger it right away (First installation, step 5) |
| NachoWALArchivingFailing | Does PostgreSQL reach the backup storage (`kubectl get pods -l app.kubernetes.io/component=backup-store`)? Is there space left there (A volume is full, Runbook)? Otherwise the WAL fills the volume of the database |
| NachoClientErrors | The lines "error in the web client" in the log of `api`, with the build, the browser and the place in the code; how to read them is in "Errors of the web client". If they began with a release, go back to the one before. If one browser or `ChunkLoadError` stands out, look at that browser, or at whether the files under `/assets/` reach people |
| NachoVolumeFilling, NachoVolumeAlmostFull | A volume is full (Runbook): expand it before it is. `resource="inodes"` means that the number of files is what runs out; a larger volume brings more of them with ext4 |
| NachoSignInErrors | The panel "Refused sign-ins" of the dashboard: `api` counts the sign-ins it refuses for a wrong address, password, one-time code or passkey, an unknown address and a locked account included, and those of an IP address that failed too often, without address or person (specification 4.4). Nacho keeps no history of sign-ins (4.3), so no log names who or from where. Two warnings of `api` carry the ID of the account, never the person: "counter of a passkey did not go up", which may be a copy of the passkey, and "secret of one-time codes cannot be opened", after a key was removed too early. The lockout of an account, the brake per IP address in `api` (The brake per IP address) and the limit at the Ingress controller (`signInRateLimit`) hold either way, and whoever is kept out by the attempts of others can still use a browser in which they signed in with their password before (specification 5.3) |

## Runbook

Four procedures for the day something goes wrong with an upgrade or a volume, each with the symptom, the first commands,
the decision and the way back. How to get data back is under Restore.

If ArgoCD syncs the environment automatically, suspend that first (as under "The database is wrong or lost"): it undoes
every `helm rollback`, `kubectl scale` and `kubectl delete` below. Where a step says `helm rollback`, take back the
commit in the repository of the environment instead and sync it. SQL runs in the primary of the database:

```sh
primary=$(kubectl get pod -l cnpg.io/cluster=nacho-postgres,cnpg.io/instanceRole=primary -o name)
kubectl exec -it $primary -c postgres -- psql nacho
```

### A migration failed or hangs

**Symptom.** `NachoRolloutStuck` fires after ten minutes, or `helm upgrade --wait` runs into its timeout. The new pods
of `api`, `realtime` and `worker` stand in `Init:Error` or `Init:CrashLoopBackOff` (failed) or stay in `Init:0/1`
(hangs). The pods of the release before keep running and serve everybody, with one exception: a migration that hangs can
hold a lock on a table they need. Requests that touch it then end with `503`, for example no channel loads, while every
pod counts as ready.

**First commands.**

```sh
kubectl get pods -l 'app.kubernetes.io/component in (api,realtime,worker)'
kubectl logs <new pod> -c migrate   # of a failed migration: its version and the error of PostgreSQL
```

```sql
-- what the database has:
select version_id, tstamp from goose_db_version order by id desc limit 3;
-- what is running, and who holds it up. The others ask for their turn four times a second (idle; a pod of
-- release 0.44.0 or before waits in the database, wait_event advisory):
select pid, state, wait_event_type, wait_event, now() - query_start as running, pg_blocking_pids(pid) as waits_for,
       left(query, 80) as query
from pg_stat_activity where application_name = 'nacho-migrate' order by query_start;
```

**What may be repeated.** All of it, and Kubernetes does so by itself. Each migration runs in a transaction: one that
fails leaves nothing behind, and the version stays where it was. The few that cannot (`NO TRANSACTION` in the first line
of the file, so far `00018`, `00058`, `00065`, `00066`, `00068`, `00069`, `00072`, `00078`, `00079`, `00081`, `00088`,
`00089`, `00090`, `00098` and `00100`) are written so that every statement can run again: what went through before the
failure stays. If a release has several migrations, those before the failed one stay, and the next attempt goes on after
them. Old pods may restart as well: their build ignores versions that it does not know. Only while a migration hangs, a restarted pod waits
behind it, an old one too; so do not restart any.

**Decision.**

- The log says `canceling statement due to lock timeout`: the migration waited three seconds for a table that somebody
  was using, and gave up so as not to hold up everybody. The next attempt usually passes. If it does not, look for the
  transaction that is in the way (`select pid, now() - xact_start, left(query, 80) from pg_stat_activity where
  xact_start < now() - interval '1 minute'`), often an export or a backup by hand, and let it finish.
- The log names data that does not fit, such as two rows with the same value: correct the data as the message or the
  release notes say (Two accounts with one address is such a case). The next attempt passes by itself.
- The migration has been running for minutes: that is not intended, whatever takes long runs as a job (`AGENTS.md`). If
  messages load, it may go on for a while. If they do not, go back.
- Anything else: go back.

**Way back.** In this order:

1. `helm rollback nacho <revision>`, to the last one that worked (`helm history nacho`). The new pods go, the old ones
   have never stopped.
2. If the query above still shows a running migration, end it. Removing its pod does not end its statement, which goes
   on and keeps its locks; and ended before step 1, the next pod starts it again:

   ```sql
   select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'nacho-migrate';
   ```
3. Check that the version is the one from before, that `kubectl rollout status deployment/nacho-api` returns and that
   messages load. If some migrations of the release did pass, the schema is now ahead of the build: Rolling back a
   release says whether that is allowed.

Rehearsed on December 23, 2026 in the local cluster (one pod per role), with a migration that fails and one that never
ends and holds a lock on `reactions`. With the first, people went on as before, a deleted old pod came back, the alert
fired after ten minutes, and the rollback took two seconds. With the second, no messages loaded until its session was
ended, although the rollback had long gone through.

### Rolling back a release

**Symptom.** The new release runs, and something in it is broken that cannot wait for the next one.

**First commands.**

```sh
helm history nacho   # the revisions and the version of the chart in each
```

The release notes of the running release and of every one between it and the target name the contract steps and what a
rollback does to the new features; so does Upgrades.

**Decision.** `helm rollback` takes back images and settings. It does not take back the schema, which stays at the
version of the newest release, nor anything people have written since. A contract step removes from the schema what the
release before no longer needs. Hence:

| Back to | Works |
|---|---|
| The release directly before | Yes. The old build runs with the newer schema and reads what the newer one wrote, and nothing written gets lost. What the new release added is out of sight until it returns, and what depends on it stands still: a job of a kind that the old build does not know is tried again later, but a workflow with a step it does not know starts no run (Upgrades names it for each release) |
| One further back | Only if none of the releases after the one that follows the target has a contract step. Otherwise the target looks for something that is gone. The same applies as when skipping releases in an upgrade (specification 7.6) |
| One before a new major version of PostgreSQL, before the database was restored from the backup, or before a volume was made larger in the values | Not with `helm rollback`. Go back with the values instead: the chart of the target, with the current `image.postgres`, `backup.serverName`, `postgres.storage.size`, `objectStore.storage.size` and `backup.store.storage.size` |

After a restore, `helm rollback` would go through and set `backup.serverName` back: the new cluster would then write
its backup into the folder of the old one, unnoticed. In the other two cases, it fails (`can't downgrade from major 18
to 17`, `can't shrink existing storage`, or `updates to statefulset spec … are forbidden`), but only for that one
resource. Everything else has gone back already, `api`, `realtime` and `worker` included, and the revision counts as
`failed`. The second row then holds for them, so decide right away: forward again, or on with the values. An upgrade
that fails in this way leaves the same half.

A rollback that went too far looks successful: Helm reports success, and the pods are ready, because they only ask
whether the database answers. No Space loads, and the log of `api` says `column … does not exist` (`42703`) or `relation
… does not exist` (`42P01`).

**Way.**

```sh
helm rollback nacho <revision>
kubectl rollout status deployment/nacho-api      # likewise nacho-realtime and nacho-worker
kubectl logs deployment/nacho-api | grep '"level":"ERROR"'
```

Then sign in, open a Space, send a message and upload a file: only that shows that the build and the schema fit.

**Way back.** Roll forward again (`helm rollback nacho <the newer revision>`): the newer build and the schema belong
together, and nothing is lost. That is also the first answer to a rollback that went too far. Only a restore helps if
the newer release cannot run either, or if it has damaged data: The database is wrong or lost, with a point in time
before the upgrade and the chart of the old release in the same rollout. Everything written since then is lost, so
prefer a release that repairs it.

Rehearsed on December 23, 2026 in the local cluster: one release back over a migration that adds something, where data
from before and after could be read and written; two releases back over one that renames a column, which ended in the
errors above although Helm reported success; and from there the restore to the minute before, after which the column had
its old name and the old build ran.

### A volume is full

**Symptom.** `NachoVolumeFilling` (over 80%) and `NachoVolumeAlmostFull` (over 90%) name the volume. They need a storage
driver that reports usage (specification 4.4), and a volume that fills within minutes overtakes them. What happens at
100% depends on the volume:

| Volume | At 100% |
|---|---|
| Database, `nacho-postgres-<n>` | At first only statements that need new space fail. Once no WAL fits anymore, PostgreSQL stops, `kubectl get cluster nacho-postgres` says `Not enough disk space`, and every role reports not ready (`NachoDeploymentUnavailable`). CloudNativePG does not switch to the standby, whose volume is as full |
| File storage, `data-nacho-object-store-<n>` | Uploads fail with `503`, large ones first. Reading goes on, and so do messages |
| Backup storage, `data-nacho-backup-store-<n>` | `NachoWALArchivingFailing`, and the jobs of the backup fail. Nobody notices in the app, but from now on the WAL stays in the volume of the database, which is the next to fill up |

**First commands.**

```sh
kubectl get pvc
kubectl get cluster nacho-postgres
kubectl exec $primary -c postgres -- df -h /var/lib/postgresql/data
kubectl get storageclass   # ALLOWVOLUMEEXPANSION of the one that the volume uses
```

```sql
-- Only while PostgreSQL runs; once it has stopped, `kubectl get cluster` alone says that the volume is full.
-- WAL: with CloudNativePG's settings, half a GiB to one and a half is normal. More than that is waiting for something:
select pg_size_pretty(sum(size)) from pg_ls_waldir();
select last_archived_time, last_failed_time from pg_stat_archiver;   -- for the backup storage
select slot_name, active, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn))
from pg_replication_slots;                                           -- for a standby
-- the largest tables:
select oid::regclass, pg_size_pretty(pg_total_relation_size(oid)) from pg_class where relkind = 'r'
order by pg_total_relation_size(oid) desc limit 10;
```

**Decision.** Expand first and look for the reason afterwards: it takes a minute or two, nothing restarts that still
runs, and nothing gets lost. Deleting is no way out of a full object storage: at 100%, it answers a deletion with `503`
as well. If WAL fills the volume of the database because the backup storage is full or gone, expand or repair the
backup storage first: PostgreSQL removes the WAL by itself once it is archived. That takes a running PostgreSQL; if it
has stopped, expand its volume as well.

- *Database, still running.* Raise `postgres.storage.size` in the values and roll out. CloudNativePG expands the volume
  of every instance.
- *Database, stopped.* The same, and expand the volumes by hand as well: the operator waits for space before it does
  anything else, the expansion included. PostgreSQL then starts by itself.

  ```sh
  kubectl patch pvc nacho-postgres-1 -p '{"spec":{"resources":{"requests":{"storage":"40Gi"}}}}'   # every instance
  ```
- *File storage and backup storage.* Patch the PVCs of all pods in the same way (`data-nacho-object-store-<n>`,
  `data-nacho-backup-store-<n>`). Do not change `objectStore.storage.size` or `backup.store.storage.size` on its own:
  Kubernetes does not let a StatefulSet change the size of its volumes, and the upgrade fails halfway (Rolling back a
  release). To have the values tell the truth again, remove the StatefulSet without its pods, which go on running, and
  roll out with the new size:

  ```sh
  kubectl delete statefulset nacho-object-store --cascade=orphan
  ```

If the StorageClass cannot expand, a new, larger volume takes over:

- *Database:* a new cluster with a larger volume from the backup (The database is wrong or lost, without a point in
  time). It lacks what the backup does not have, everything since `last_archived_time`: if archiving had stopped because
  the backup storage was full, that can be days, and it exists only in the volume that goes with the old cluster. Bring
  archiving back first, or copy the volume, before you delete anything.
- *File storage:* what the last sync has not copied goes with the volume. So nobody may send files anymore when it runs,
  and it has to have succeeded before anything is deleted. The app stands still from the moment `api` stops to the
  rollout. An upload already under way can still arrive, but without `api` no message with it is ever sent. The sync
  stays suspended to the end: a run against the new, empty storage would take every file for deleted.

  ```sh
  kubectl patch cronjob nacho-backup-files -p '{"spec":{"suspend":true}}'
  kubectl get jobs   # go on once every nacho-backup-files-… is Complete or Failed
  kubectl scale deployment nacho-api nacho-worker --replicas=0
  kubectl wait pod -l 'app.kubernetes.io/component in (api,worker)' --for=delete --timeout=5m
  kubectl delete job nacho-backup-files-last --ignore-not-found   # from an earlier attempt
  kubectl create job --from=cronjob/nacho-backup-files nacho-backup-files-last
  kubectl get job nacho-backup-files-last --watch   # until it is Complete or Failed; a full storage can still be read
  ```

  Go on only if this job is `Complete`. If it is `Failed`, the backup lacks files, and `kubectl logs
  job/nacho-backup-files-last` says why: repair that and repeat the last three commands. If a storage does not answer,
  the job stays `Running` for minutes without a line in its log. Up to here nothing is lost; to break off, scale both
  roles up again and let the CronJob run again.

  ```sh
  kubectl delete statefulset nacho-object-store
  kubectl delete pvc data-nacho-object-store-0   # of every pod
  # Roll out with the new objectStore.storage.size. That starts both roles again (one with autoscaling: scale it to one
  # pod), and api creates the bucket as soon as the new storage is ready:
  kubectl logs deployment/nacho-api | grep 'bucket for files is set up'
  ```

  Then fill it as under "The file storage is lost", whose last step lets the sync run again. Until a file is back, its
  message shows it as unavailable.
- *Backup storage:* one outside the chart (`backup.store.enabled: false`, External data stores), whose buckets have to
  exist already. The old volume stays, and its content can be copied over. Or a larger one in the cluster, filled from
  the copy outside it; without such a copy, the earlier backups are gone with the volume. The app keeps running. In
  every case, make a full backup right away (First installation, step 5): until then, no restore from the new storage is
  possible.

  For a larger one in the cluster, the copy has to have succeeded before anything is deleted. Without
  `backup.offsite.enabled`, there is none, and the steps begin with the StatefulSet:

  ```sh
  kubectl patch cronjob nacho-backup-offsite -p '{"spec":{"suspend":true}}'
  kubectl get jobs   # go on once every nacho-backup-offsite-… is Complete or Failed
  kubectl delete job nacho-backup-offsite-last --ignore-not-found   # from an earlier attempt
  kubectl create job --from=cronjob/nacho-backup-offsite nacho-backup-offsite-last
  kubectl get job nacho-backup-offsite-last --watch   # go on only if it is Complete
  kubectl delete statefulset nacho-backup-store
  kubectl delete pvc data-nacho-backup-store-0   # of every pod
  # Roll out with the new backup.store.storage.size, which creates the buckets as well.
  ```

  Then fill it from the target (The backup storage was emptied, step 2), whose last steps let the copy run again and
  make the full backup. What PostgreSQL archived after the last copy is gone with the volume: no restore reaches a point
  in time between that copy and the new full backup.

**What may be deleted, and what never.**

| Volume | May go | Never |
|---|---|---|
| Database | Nothing by hand. Deleting messages or Spaces in the app makes room inside PostgreSQL for new rows; the volume does not get emptier from it | Anything in `pg_wal` or elsewhere in the data directory: the database does not start anymore, or loses what has not been written elsewhere |
| File storage | Nothing by hand. A deleted message or Space gives its files free only after 30 days (specification 7.4), so it is no help today | Objects in the bucket: their messages show them as unavailable |
| Backup storage | The folder of an earlier database cluster (`nacho-db/<old backup.serverName>/`), once the current one covers `backup.retentionDays` days. Or lower `backup.retentionDays`: the plugin then removes older backups of the database, and the next sync that succeeds the older days of `nacho-files/deleted`, which may also go by hand, whole days from the oldest on. That limits how far back a restore reaches. Both need a storage that is not completely full. The copy outside the cluster refuses to follow either of them once (The backup storage was emptied, step 3) | Single files in the folder of the current cluster, `wals` or `base`: a gap makes every later point in time unreachable. `nacho-files/current` |

**Way back.** There is none, and none is needed: a volume does not get smaller again. CloudNativePG refuses a smaller
size, and a rollback to a revision with one as well (Rolling back a release). Afterwards, the alerts go silent, `kubectl
get cluster nacho-postgres` says `Cluster in healthy state`, and `last_archived_time` is younger than ten minutes.

Rehearsed on December 23 and 24, 2026 in the local cluster, with an LVM StorageClass that can expand and each of the
three volumes in turn. The database stopped as described; raising the size in the values alone changed nothing, and
with the PVC patched it ran 36 seconds later, without losing anything. The running database got its larger volume from
the values alone, in just over a minute. The file storage refused uploads and the backup storage the WAL, the alert
fired for both, and after the expansion archiving went on by itself. A StatefulSet was replaced with a larger size
while its pod went on running, and an upgrade and a rollback that Kubernetes refused for it left the other half done.
The steps for a StorageClass that cannot expand were carried out for the file storage and for the backup storage, the
latter with a second object storage as the target. For the file storage, the last sync failed at first, for a wrong key,
and nothing was deleted before it was repeated; a file sent after the last hourly run was there again afterwards. With
few files, the app stood still for less than a minute, plus the time for the repair. The database was not tried with a
standby, and neither storage as a distributed setup.

### A new major version of PostgreSQL

**When.** `image.postgres` names a new major version, by your own choice or because the chart's default does (its
release notes say so). CloudNativePG then upgrades the cluster in place with `pg_upgrade`. The application stands still
meanwhile, and there is no way back in place. To choose the day yourself, keep the old image in the values of the
environment when the chart brings a new one.

Before that, check that the version of the CloudNativePG operator supports the new one, and that both images come from
the same Debian release (`trixie` in the tag), as `pg_upgrade` demands. The restore check of the last Sunday has to have
passed.

**First commands.**

1. Stop the application. It saves time as well: PostgreSQL otherwise waits up to three minutes for the connections to
   end.

   ```sh
   kubectl scale deployment nacho-api nacho-realtime nacho-worker --replicas=0
   ```
2. Make a full backup under a new name and wait for it (First installation, step 5). It is the last one of the old
   version, and the only way back once the new one has run: go on only if `kubectl get backups` shows it as `completed`.
3. Change the image and the folder of the backup together, and roll out. The new version is a new cluster to the backup,
   and its WAL must not get between the old one's:

   ```yaml
   image:
     postgres: ghcr.io/cloudnative-pg/postgresql:18.4-standard-trixie
   backup:
     serverName: nacho-postgres-18
   ```
4. Watch it. The rollout also brings back the pods of the application. Until the database is there, their init container
   fails and is tried again, at first after seconds and later after up to five minutes (`Init:Error`,
   `Init:CrashLoopBackOff`); delete the pods if that takes too long afterwards. A role with autoscaling stays at zero:
   scale it to one pod once the database is there, and the autoscaler goes on from there.

   ```sh
   kubectl get cluster nacho-postgres -w   # Upgrading Postgres major version … Cluster in healthy state
   # What pg_upgrade says; the job goes once it is done:
   kubectl logs -l cnpg.io/jobRole=major-upgrade --tail=-1 -f
   kubectl get deployment nacho-api nacho-realtime nacho-worker
   ```

   Only the primary is upgraded. CloudNativePG then deletes the volume of the standby and clones it anew; until
   `kubectl get cluster nacho-postgres` shows all instances ready, nothing takes over if the primary fails.
5. Renew the statistics of the planner, of which `pg_upgrade` takes along only a part: `ANALYZE;` in the database
   `nacho`, as the user `postgres`.
6. Make a full backup right away: until then nothing after the upgrade can be restored. Then run the restore check
   (`kubectl create job --from=cronjob/nacho-restore-check nacho-restore-check-18`).

**Decision.** If the job fails or its image cannot be pulled, nothing has changed yet: go back. If the cluster is
healthy and only the application has trouble, look there first; the way back from here costs everything written since
step 1.

**Way back.**

- *The upgrade did not go through.* `helm rollback nacho <the revision before>`: image and folder return, CloudNativePG
  removes the job and starts the old version on the old data. Scale the roles with autoscaling to one pod here as well.
- *The new version has run.* `helm rollback` to a revision with the old one fails for the database and goes through for
  the rest (Rolling back a release), so do not try it. What remains is a new cluster of the old version from the old
  folder, as under "The database is wrong or lost": the old `image.postgres`, `postgres.recovery.serverName` with the
  old folder, no `targetTime`, and a third name in `backup.serverName`. Everything since step 1 is lost.
- *A point in time before the upgrade*, for whatever reason, only the old folder has, and only with the old image. Keep
  it until the new one covers `backup.retentionDays` days.

Rehearsed on December 23, 2026 in the local cluster, from 17.10 to 18.4 (CloudNativePG 1.30.2, Barman Cloud plugin
0.16.0), with a database of 35 MB and, unless stated otherwise, one instance:

- With the application stopped first, about a minute from step 3 to the first ready pod; with it running, five, three of
  them waiting for the connections. Accounts, messages and files were there, and backup and restore check passed.
- With a standby and an empty database: the primary was back after a minute and a half, the standby 20 seconds later.
- An upgrade to an image that does not exist: after the rollback, the old version ran again within 15 seconds.
- The way back to 17 after 18 had run: `helm rollback` failed at the database, and the restore from the old folder was
  ready in a minute.

## Restore

What the backup contains and how often is in 7.4. Four cases:

### The database is wrong or lost

An operating error, a broken migration or a lost volume: the cluster `nacho-postgres` is rebuilt from the backup, to a
point in time within the last `backup.retentionDays` days (default 30). For a point in time within the last 30 days,
files do not need to be restored: an object is never overwritten and is removed only 30 days after deletion, so the
database finds every file it references (7.4). If the point in time is further back, see step 4.

If the environment runs through ArgoCD with automatic sync, suspend it first (remove `spec.syncPolicy.automated` from
the Application or `argocd app set nacho --sync-policy none`) and re-enable it only after step 3. Otherwise ArgoCD
resets the number of pods and immediately recreates the deleted cluster, empty, from the old values; the recovery from
the backup then no longer takes effect, because it applies only at creation.

1. Decide on the point in time, shortly before the error. Shut down the application so that nobody writes anymore:
   ```sh
   kubectl scale deployment nacho-api nacho-realtime nacho-worker --replicas=0
   ```
   This does with autoscaling as well: an autoscaler leaves a Deployment alone that has been scaled to zero.

   If the database still runs and the point in time is less than ten minutes ago, let the WAL up to it reach the backup
   first: `select pg_switch_wal();`, and wait until `last_archived_time` in `pg_stat_archiver` is later than that (SQL as
   in the Runbook). Otherwise the last minutes are missing, and a recovery whose point in time lies after the end of the
   WAL fails.
2. Remove the old cluster. The backup stays in its own storage; the volumes of the database go with the cluster.
   ```sh
   kubectl delete cluster nacho-postgres
   ```
3. Enable the recovery from the backup in the values. The new cluster writes to a new folder of the backup; the old one
   stays as it is:
   ```yaml
   postgres:
     recovery:
       enabled: true
       serverName: nacho-postgres      # where the old cluster wrote: its backup.serverName
       targetTime: "2026-12-06 09:55:00+01:00"
   backup:
     serverName: nacho-postgres-2
   ```

   The point in time has to lie after the first full backup in that folder; otherwise the pod
   `nacho-postgres-1-full-recovery-…` ends with `no target backup found`. Without `targetTime`, the recovery goes up to
   the end of the WAL, so remove one that an earlier restore left in the values.
4. Roll out and wait until the cluster is ready (`kubectl get cluster nacho-postgres`). The rollout brings back the
   application with the number of pods from the values, all at once. A role with autoscaling stays at zero, because its
   number is not in the values: scale it to one pod (`kubectl scale deployment <name> --replicas=1`), `worker` first
   because of the deleted accounts below, and the autoscaler goes on from there.

   Whatever happened after the point in time no longer applies: messages,
   registrations, sign-ins, including deleted Spaces. Deleted accounts stay deleted: a marker in the file storage
   records every deletion, and on start `worker` restarts every deletion that the database has forgotten
   (specification 7.4). In the seconds until then, such an account can still sign in; the restarted deletion
   ends this session too. If the log of `worker` then shows
   `a deletion done again leaves a space without an active owner`, the named Space no longer has an active owner; give
   a member the role `owner` there (`memberships.role`).

   Bots' tokens revoked after the point in time count again, and bots removed after it are back with theirs: nothing
   outside the database records a revocation. Ask the owners of the Spaces concerned to revoke under "Integrations"
   what they revoked since; the audit log of the Space, if its export was taken later, names each `token.revoked`
   and `bot.removed` (specification 3.22).

   If the point in time is more than 30 days back, the file storage has already removed objects that the database
   references again; their messages show them as unavailable. They are in the backup under `nacho-files/deleted/<day>`:
   copy back the days from the point in time onward as under "The file storage is lost", only those with `deleted/`.
5. Run a full backup right away, as during the first installation: otherwise the new folder has none until the night,
   and `NachoDatabaseBackupOverdue` fires. Then the restore check.
6. The values under `postgres.recovery` stay in place; they take effect only at creation. Delete the old folder of the
   backup (`s3://nacho-db/nacho-postgres/`) only once the new one covers 30 days. The copy outside the cluster then
   refuses to follow; let this deletion pass once (The backup storage was emptied, step 3).

### The file storage is lost

The sync has every file in `nacho-files/current` and whatever disappeared since then in `nacho-files/deleted/<day>`. It
runs every hour; what was uploaded since its last run is lost, at most the files of an hour, as long as a run takes
less than that (Sizing).
Suspend the sync first and wait until no run of it is under way: it would move whatever is not back yet to
`deleted/<day>`, and what it moves after that day was copied would be missing without an error. With rclone, from a pod
that reaches both storages, copy everything back into the bucket of the files, first the deleted objects, then the
latest state; existing objects stay as they are:

```sh
kubectl patch cronjob nacho-backup-files -p '{"spec":{"suspend":true}}'
kubectl get jobs   # go on once every nacho-backup-files-… is Complete or Failed
# In the pod:
rclone copy backup:nacho-files/deleted/<day> files:nacho --ignore-existing   # per day
rclone copy backup:nacho-files/current files:nacho --ignore-existing
rclone check backup:nacho-files/current files:nacho --one-way --size-only    # 0 differences found
# Afterwards:
kubectl delete job nacho-backup-shell
kubectl patch cronjob nacho-backup-files -p '{"spec":{"suspend":false}}'
```

The remotes `backup:` and `files:` are those of the CronJob `nacho-backup-files`: start a pod from it as under "The
backup storage was emptied" (step 2), with `--from=cronjob/nacho-backup-files` and without suspending
`nacho-backup-offsite`; no passwords are needed there. Files that were uploaded after the last sync are lost; their
messages show them as unavailable. If one of them was still waiting for its scan, `file_scan` keeps trying, and
NachoJobsDiscarded fires until the message has been deleted. Objects that no row points to anymore do no harm.

### The backup storage was emptied

`nacho-backup-offsite` fails with `REFUSED` in its log. Either the backup storage in the cluster holds no completed
full backup of the database, or more than `backup.offsite.maxDeletePercent` percent (20) of what the target holds in one
folder are gone from it: the log names the folder, for example `nacho-postgres/base` (full backups),
`nacho-postgres/wals`, `current/spaces` or `deleted/<day>`. The target still has all of it. New objects go on arriving
there, and nothing is deleted in either bucket until the cause is settled. Do not leave it at that: what is new counts
too, so within a month the share of what was lost can fall below the limit, and a run then deletes it at the target.

1. Look at the storage: `kubectl get pods,pvc -l app.kubernetes.io/component=backup-store`. A new volume means that it
   came back empty, and the backup in the cluster starts over: until it is filled again, only the target reaches back.
2. If it was lost or emptied, fill it again from the target. First suspend the CronJob and wait until no run of it is
   under way (`kubectl get jobs`): once most of it is back, a run would take what is still missing for expired and
   delete it at the target. A pod with the settings of the CronJob reaches both storages:

   ```sh
   kubectl patch cronjob nacho-backup-offsite -p '{"spec":{"suspend":true}}'
   kubectl create job nacho-backup-shell --from=cronjob/nacho-backup-offsite --dry-run=client -o yaml \
     | kubectl patch --local -f - --type json -o yaml \
       -p '[{"op": "replace", "path": "/spec/template/spec/containers/0/command", "value": ["sleep", "21600"]}]' \
     | kubectl create -f -
   kubectl wait pod -l job-name=nacho-backup-shell --for=condition=Ready
   kubectl exec -it job/nacho-backup-shell -- sh
   ```

   and in it, with the passwords in the form rclone expects:

   ```sh
   export RCLONE_CONFIG_OFFSITE_PASSWORD=$(rclone obscure "$CRYPT_PASSWORD")
   export RCLONE_CONFIG_OFFSITE_PASSWORD2=$(rclone obscure "$CRYPT_SALT")
   rclone copy offsite:nacho-db backup:nacho-db --ignore-existing
   rclone copy offsite:nacho-files backup:nacho-files --ignore-existing
   rclone check offsite:nacho-db backup:nacho-db --one-way --size-only         # both: 0 differences found
   rclone check offsite:nacho-files backup:nacho-files --one-way --size-only
   ```

   The pod ends after six hours; then delete the job and start it again, and the copy continues where it stopped. Only
   when nothing is missing anymore, let the CronJob run again:

   ```sh
   kubectl delete job nacho-backup-shell
   kubectl patch cronjob nacho-backup-offsite -p '{"spec":{"suspend":false}}'
   ```

   Then make a full backup under a new name, as during the first installation. The next run finds everything in place
   and passes.
3. If the deletion is on purpose, let it pass with one run; the values stay as they are, and the next run is guarded
   again:

   ```sh
   kubectl delete job nacho-backup-offsite-once --ignore-not-found   # from an earlier time
   kubectl create job nacho-backup-offsite-once --from=cronjob/nacho-backup-offsite --dry-run=client -o yaml \
     | kubectl set env --local -f - MAX_DELETE_PERCENT=100 -o yaml | kubectl create -f -
   ```

   This is the case after `backup.retentionDays` was lowered and after an old folder of the database was deleted. It is
   also the case when much expires at once: the target could not be reached for more than six days, the storage was
   filled again more than six days after its loss, or one day had far more WAL (a large import, `REINDEX`) or full
   backups than the others. Without a completed full backup this run fails as well: make one first.

### The cluster is lost

Only the copy outside the cluster helps (`backup.offsite`). It is encrypted with rclone crypt; CloudNativePG cannot read
it like that.

1. From an operations machine, fetch the copy, decrypted, into an S3 storage that the new cluster reaches. The remotes
   `offsites3:` (the target) and `offsite:` (crypt on top of it) are those of the CronJob `nacho-backup-offsite`, with
   the fields of the Secret `nacho-backup-offsite` from the vault; `restore:` is the new storage:

   ```sh
   export RCLONE_CONFIG_OFFSITES3_TYPE=s3 RCLONE_CONFIG_OFFSITES3_PROVIDER=Other
   export RCLONE_CONFIG_OFFSITES3_ENDPOINT=https://s3.offsite.example RCLONE_CONFIG_OFFSITES3_REGION=eu-central-1
   export RCLONE_CONFIG_OFFSITES3_FORCE_PATH_STYLE=true   # backup.offsite.pathStyle
   export RCLONE_CONFIG_OFFSITES3_ACCESS_KEY_ID='<accessKey>' RCLONE_CONFIG_OFFSITES3_SECRET_ACCESS_KEY='<secretKey>'
   export RCLONE_CONFIG_OFFSITE_TYPE=crypt RCLONE_CONFIG_OFFSITE_REMOTE=offsites3:nacho-backup   # backup.offsite.bucket
   export RCLONE_CONFIG_OFFSITE_PASSWORD="$(rclone obscure '<cryptPassword>')"
   export RCLONE_CONFIG_OFFSITE_PASSWORD2="$(rclone obscure '<cryptSalt>')"
   export RCLONE_CONFIG_RESTORE_TYPE=s3 RCLONE_CONFIG_RESTORE_PROVIDER=Other
   export RCLONE_CONFIG_RESTORE_ENDPOINT=https://s3.restore.example RCLONE_CONFIG_RESTORE_REGION=us-east-1
   export RCLONE_CONFIG_RESTORE_FORCE_PATH_STYLE=true
   export RCLONE_CONFIG_RESTORE_ACCESS_KEY_ID='<its key>' RCLONE_CONFIG_RESTORE_SECRET_ACCESS_KEY='<its secret>'
   rclone lsf offsite:   # nacho-db/ and nacho-files/: the crypt keys fit
   rclone copy offsite:nacho-db restore:nacho-db
   rclone copy offsite:nacho-files restore:nacho-files
   ```

   If the backup in the cluster was emptied before the loss, the copy still has everything (The backup storage was
   emptied). Objects damaged there, or deleted at the target itself, only its earlier versions still hold. Then set a
   point in time before the damage, for the target alone, and copy as above: rclone reads the versions that were current
   then. The option `--s3-version-at` does not do: it applies to `restore:` too, and rclone refuses to write there.
   Reading versions takes rights that the job's credentials do not need otherwise (`s3:ListBucketVersions` and
   `s3:GetObjectVersion`): use an administrator's.

   ```sh
   export RCLONE_CONFIG_OFFSITES3_VERSION_AT=2026-12-20T00:00:00Z
   ```

2. Set up a new cluster as during the first installation, with the same entries in OpenBao, or with the copies of the
   Secrets created before the installation (Secrets). Only `nacho-backup-store` gets the keys of the storage from
   step 1. The values name that storage as the backup, and the database is created from it:

   ```yaml
   postgres:
     recovery:
       enabled: true
       serverName: nacho-postgres      # where the lost cluster wrote: its backup.serverName
   backup:
     serverName: nacho-postgres-2
     store:
       enabled: false
       external:
         endpoint: https://s3.restore.example
         region: us-east-1
   ```

   Without `targetTime`, CloudNativePG replays all the WAL that the copy has: at most the last hour is missing.
3. Fetch the files from `nacho-files` into the new file storage as above (The file storage is lost), and suspend their
   sync first, as described there: it runs every hour and finds the new storage empty. If it has already moved
   `current` to `deleted/<day>`, that day holds them. The files uploaded since the start of the last sync that was
   through when the last complete copy began are missing: at most the last hour and a half, as long as a sync takes less
   than half an hour (Sizing) and a copy less than an hour.
4. Run a full backup, `nacho-backup-files` and `nacho-backup-offsite` right away, as during the first installation. The
   storage from step 1 stays the backup storage. To go back to the one in the cluster, set `backup.store.enabled: true`
   again: it starts empty, so fill it from the target (The backup storage was emptied, step 2).

Rehearsed locally: the restore into a copy every week (`nacho-restore-check`, `task test:restore`) and, by hand:

- Once the cluster that the chart creates with `postgres.recovery`, as a copy next to the running one. It held the state
  up to the point in time and nothing after it, the three logins of the time, Keycloak's among them, logged in with the
  passwords from their Secrets, the Keycloak realm was there, and WAL and full backup went to the new folder.
- Once the loss of the cluster (v0.86), with an S3 storage outside it as the target: the cluster was deleted and built
  anew from the target alone, steps 1 to 4, including the way back to the backup storage in the cluster. An account,
  its message and its two files were there again, and its password still signed in. The Secrets were the fixed ones of
  the local cluster, not ones from a vault. `task test:restore:offsite` repeats the way from the target to a database,
  with a mark that only the WAL has, and to the files.
- Once the emptied backup storage (v0.86), after its volume was deleted: the job refused, the alert fired, the target
  kept every object, and it was filled again from there.
- Once the way back from earlier versions at the target (v0.86), between two storages without a cluster: an overwritten
  object and deleted ones were there again as before the damage.
- Once "The database is wrong or lost" in the running cluster (v0.98), with a point in time shortly before the error:
  `nacho-postgres` was removed and created anew from the backup, ready after a minute. What had been written before the
  point in time was there, and WAL and a full backup went to the new folder.

## Uninstalling

Uninstalling the chart deletes no data, and neither does another name prefix or what ArgoCD prunes or deletes
(specification 7.1). Deleting them is a step of its own, at the end of this section. This is left of the release
`nacho`:

| What stays | Why |
|---|---|
| The database: the `Cluster` `nacho-postgres` with its pods, Services and volumes. It goes on running | Its annotations for Helm and ArgoCD (`postgres.keepOnUninstall`, on by default) |
| With the backup of the database, the `ObjectStore` `nacho-backup` and the Secret `nacho-backup-region` | The same annotations: the database writes its backup with them |
| The volumes of the file storage and of the backup storage: the claims `data-nacho-object-store-<n>` and `data-nacho-backup-store-<n>` | Kubernetes keeps the volumes of a StatefulSet that goes; ArgoCD does because of an annotation on them |
| The Secrets the chart's job generated, and those created by hand | They do not belong to the release (Secrets) |

Everything else goes. With External Secrets, the Secrets are part of that and come back from the store with the next
installation. The daily `Backup` objects go too; the full backups they list stay in the backup storage. The same is left
of a store that is switched off, for example for an external PostgreSQL (`postgres.enabled: false`), until you delete it
by its names, with the lines for that store at the end of this section. ArgoCD shows an application as out of sync as long as something is there that it may not prune.

Three things to know about the time without the release:

- The annotations are there only once a release that has them has been rolled out. An installation from before is
  upgraded first, under its old name (Upgrades), and only then uninstalled, renamed or deleted in ArgoCD.
- The NetworkPolicies go: every pod in the cluster reaches the database then, and only its passwords protect it.
- The chart's backup storage does not run, so the database collects its WAL on its own volume, and hands it over once
  the storage is back. With a storage outside the chart, it goes on writing there, except with External Secrets: the
  Secret with the keys of the storage goes. For more than a few days, stop the database; its volumes stay:

  ```sh
  kubectl annotate cluster nacho-postgres --overwrite cnpg.io/hibernation=on
  ```

  Start it again right before the next installation, whose migrations wait for it: `cnpg.io/hibernation=off`.

### Coming back

Install the chart again with the same release name, namespace and values (Getting a release). Helm takes over what
carries its release, the storages find their volumes by name, and the job leaves the Secrets that are there: accounts,
sessions, messages and files are as before. If the Secrets were deleted, recreate them from your copy first (Secrets).

Under another release name, two things are needed. `fullnameOverride` keeps the old name prefix, because everything
that stayed is found by its name; without it, the installation comes up empty, and nothing refuses. And Helm refuses to
take over what belongs to another release (`invalid ownership metadata`): name the new one in the annotations, here for
the release `chat`.

```sh
for kept in cluster/nacho-postgres objectstore/nacho-backup secret/nacho-backup-region; do   # the last two: with backup
  kubectl annotate "$kept" --overwrite meta.helm.sh/release-name=chat meta.helm.sh/release-namespace=nacho
done
helm install chat oci://ghcr.io/u-nik/nacho-chat/nacho --version "$version" --namespace nacho \
  --values values.yaml --set fullnameOverride=nacho
```

ArgoCD takes over what it finds under its names without asking. The other way round, from ArgoCD to Helm, what stayed
belongs to no release of Helm: set the same annotations, also where the name stays, and install with
`--force-conflicts`, because the fields still belong to ArgoCD (`conflict with "argocd-controller"`). In another
namespace, the data are not there: rebuild the installation from the backup (Restore, The cluster is lost).

### Another name prefix

With another `fullnameOverride`, everything would start empty next to the old data. Helm refuses that before it changes
anything: "the database of the release nacho is the Cluster nacho-postgres, but with the name prefix …". Set the prefix
back, as the message says. ArgoCD renders the chart without looking into the cluster, so nothing refuses there: the
installation comes up empty. The old data are still there: set the prefix back, and delete what was created under the
other one by its names, as at the end of this section with `prefix=` set to the other one, and not the namespace. The
same holds, also with Helm, for an installation with an external PostgreSQL, whose files alone are in the cluster.

To start with an empty database on purpose and keep the old one, take the old one out of the release first. It stays
only with its annotations: where the command below does not print `keep`, upgrade first, under the old name and with
`postgres.keepOnUninstall` on. It goes on running, but without the chart's backup storage, whose name changes too: stop
it as above.

```sh
kubectl get cluster nacho-postgres --output jsonpath='{.metadata.annotations.helm\.sh/resource-policy}'
kubectl label cluster nacho-postgres app.kubernetes.io/instance-
```

The data cannot be renamed. They move under another prefix only through a backup in a storage outside the chart
(`backup.store.external`), as after the loss of the cluster (Restore, The cluster is lost), also after taking the old
database out of the release.

### Deleting everything

This cannot be undone. If the namespace holds nothing but Nacho, uninstall and delete the namespace, with all volumes
and Secrets in it:

```sh
helm uninstall nacho --namespace nacho   # or delete the application in ArgoCD
kubectl delete namespace nacho
```

Otherwise, one by one, by the names with the prefix whose data are to go, once nothing runs under it anymore. The labels
carry only the release, not the prefix, and would also match what stays.

```sh
prefix=nacho
kubectl delete cluster "$prefix-postgres"   # the database with its volumes
kubectl delete cluster "$prefix-restore-copy" --ignore-not-found   # left over if a restore check was running
kubectl delete "objectstore/$prefix-backup" "secret/$prefix-backup-region" --ignore-not-found   # with backup
kubectl delete $(kubectl get pvc --output name | grep -E "/data-$prefix-(object|backup)-store-[0-9]+$")
for name in app db-app db-migrate object-store backup-store push captcha calls nats; do
  kubectl delete secret "$prefix-$name" --ignore-not-found
done
kubectl get secrets --selector app.kubernetes.io/component=generated-secret   # left: names of your own under `secrets`
```

What was created by hand goes by hand: the Secrets for SMTP, the identity providers and the copy outside the cluster,
and `Backup` objects such as the one of the first installation. cert-manager leaves the Secrets with the TLS
certificates. Outside the cluster, delete the copy at its target (`backup.offsite`), with its earlier versions, the
backup in a storage outside the chart, the entries in OpenBao and your copy of the generated Secrets. A StorageClass
with `reclaimPolicy: Retain` keeps the volumes themselves: `kubectl get pv`.
