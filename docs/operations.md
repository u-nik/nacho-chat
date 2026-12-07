# Operations

How an environment of Nacho is set up, runs and is rebuilt after a loss. What is built and why is in the
[specification](specification.md); it prevails in any contradiction. This guide is a proposal from M5: everything here
has been rehearsed only in the local cluster; there is no production environment yet.

In the commands, `kubectl` stands for the context of the environment and the namespace `nacho`, for example
`kubectl --context prod --namespace nacho`.

## What the cluster must provide

The chart creates only the application and its data stores (specification 7.1). The following must exist beforehand:

| Component | What for | Locally with |
|---|---|---|
| At least four nodes | The two instances of PostgreSQL are on different nodes. The backup storage is on neither of them and not next to the single pod of the file storage (`backup.store.separateNodes: required`); it may sit next to a pod of a distributed setup. The pods of a distributed setup are on different nodes (`objectStore.replicas: 4`, `objectStore.separateNodes: required`). With fewer nodes, a pod stays `Pending`, in the worst case the backup storage, and with it the WAL archive | one node, `preferred` |
| StorageClass with replicated volumes | Database, files, backup (7.3). A distributed setup for the files carries its own redundancy and makes do with volumes that live only on their node (`objectStore.storage.storageClass`) | local-path |
| Network plugin that enforces NetworkPolicies | `networkPolicies` (7.1); without it they have no effect | kindnet |
| Traefik as Ingress controller | Middleware for the limit per IP address; an entrypoint `readTimeout` of at least 15 minutes for uploads (5.10) | chart 43.0.1 |
| cert-manager | Certificates for the three hostnames; the Barman Cloud plugin needs it as well | v1.21.3 |
| CloudNativePG with the Barman Cloud plugin in the namespace `cnpg-system` | Database and its backup | chart 0.29.2, plugin 0.9.0 |
| External Secrets with a ClusterSecretStore for OpenBao | All Secrets (below) | fixed development values |
| Prometheus Operator, kube-state-metrics, Alertmanager, Grafana with the sidecar for dashboards | `observability` (4.4), for example kube-prometheus-stack in the namespace `monitoring` | nothing |
| metrics-server and prometheus-adapter | Autoscaling by CPU, connections and backlog (7.1) | nothing |
| Tempo or an OpenTelemetry Collector with OTLP over HTTP | `observability.traces` (4.4) | nothing |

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

Likewise `nacho-auth-tls` and `nacho-files-tls`. If the issuer validates via HTTP-01, cert-manager creates a solver for
it in the namespace; the NetworkPolicy `nacho-acme-http01-solver` lets the Ingress controller reach it, and the default
deny keeps everything else away.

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

## Values

[`values.production.yaml`](values.production.yaml) is the starting point: hostnames, certificates, autoscaling, SMTP,
the target of the copy outside the cluster, External Secrets and the observability stack. The real file lives in the
repository of the environment from which ArgoCD rolls out (7.5), not here. `task chart:check` checks the chart with the
example, so that the example matches the chart.

The defaults in [`.infra/values.yaml`](../.infra/values.yaml) are those of production; every switch is described there.
To be decided before the first installation:

- `hosts`: the domain is open (specification 10, question 3).
- `backup.offsite`: the target is open (10, question 1). Without a target, it stays at `enabled: false`, and the backup
  exists only in the cluster (7.4).
- `keycloak.identityProviders`: Google and Microsoft only once the applications have been created there
  (10, question 4).
- `smtp`: host, port and sender of the provider.

## Secrets in OpenBao

With `externalSecrets.enabled`, the chart creates one ExternalSecret per Secret. It takes all fields of the entry
`<externalSecrets.prefix>/<secret name>` from the store `externalSecrets.storeRef`, by default `nacho/nacho-app` and so
on from the ClusterSecretStore `openbao`. How the store reaches OpenBao and authenticates there is up to the cluster;
the chart knows only its name. Only the Secrets that the other switches need are created.

| Entry | Fields | Source |
|---|---|---|
| `nacho/nacho-app` | `NACHO_SECRET_KEYS`, `NACHO_OIDC_CLIENT_SECRET`, `NACHO_KEYCLOAK_ADMIN_CLIENT_SECRET` | The session keys: 32 bytes in Base64, several separated by commas (5.3). The two client secrets freely chosen; keycloak-config-cli enters them in the realm |
| `nacho/nacho-db-app` | `username` = `nacho_app`, `password` | freely chosen |
| `nacho/nacho-db-migrate` | `username` = `nacho_migrate`, `password` | freely chosen |
| `nacho/nacho-db-keycloak` | `username` = `keycloak`, `password` | freely chosen |
| `nacho/nacho-keycloak-admin` | `username`, `password` | the first Keycloak admin in the realm `master`; keycloak-config-cli sets up the realm with it |
| `nacho/nacho-object-store` | `accessKey`, `secretKey` | freely chosen for the chart's storage, otherwise from the S3 service |
| `nacho/nacho-backup-store` | `accessKey`, `secretKey` | likewise, for the backup storage |
| `nacho/nacho-backup-offsite` | `accessKey`, `secretKey`, `cryptPassword`, `cryptSalt` | credentials from the target outside the cluster; the two rclone crypt keys freely chosen (only with `backup.offsite.enabled`) |
| `nacho/nacho-smtp` | `username`, `password` | from the SMTP provider (only with `smtp.auth`) |
| `nacho/nacho-push` | `vapidPrivateKey` | the private key for Web Push (only with `push.enabled`) |
| `nacho/nacho-captcha` | `hmacKey` | freely chosen (only with `keycloak.captcha.enabled`) |
| `nacho/nacho-identity-providers` | `googleClientSecret`, `microsoftClientSecret` | from the Google and Microsoft consoles (only if one of them is enabled) |

The values are best generated where they belong, without a detour through a file. With the OpenBao CLI and a KV store
of version 2 at `secret` (the path depends on the store):

```sh
bao kv put -mount=secret nacho/nacho-app \
  NACHO_SECRET_KEYS="$(openssl rand -base64 32)" \
  NACHO_OIDC_CLIENT_SECRET="$(openssl rand -hex 32)" \
  NACHO_KEYCLOAK_ADMIN_CLIENT_SECRET="$(openssl rand -hex 32)"
bao kv put -mount=secret nacho/nacho-db-app username=nacho_app password="$(openssl rand -hex 32)"
bao kv put -mount=secret nacho/nacho-captcha hmacKey="$(openssl rand -hex 32)"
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

## First installation

1. Cluster and namespace as above; create the entries in OpenBao.
2. Put the values of the environment in its repository and create the Application in ArgoCD. Without ArgoCD,
   `helm upgrade --install nacho .infra --namespace nacho --values <file>` also works.
3. Wait until everything is ready. Pods that need a Secret wait until External Secrets has created it; CloudNativePG
   creates the database, the three roles migrate it in their init container, and keycloak-config-cli sets up the realm
   after the rollout (hook `PostSync` in ArgoCD, `post-install` in Helm).

   ```sh
   kubectl get externalsecrets,clusters.postgresql.cnpg.io,pods
   ```
4. Register once, create a Space, send a message and upload a file. The file must have been checked after a few
   seconds; if it stays at "Being checked …", `clamd` has no signatures yet
   (`kubectl logs deploy/nacho-clamd -c freshclam`).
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

   With `backup.offsite.enabled`, likewise `cronjob/nacho-backup-offsite`.
6. Open the dashboard "Nacho" in Grafana; in Prometheus, the rules of the group `nacho.*` are listed under Alerts.

## Upgrades

An upgrade is a new state of the values (or of the chart) in the repository of the environment; ArgoCD rolls it out.
The roles switch pod by pod. The first new pod of each role migrates the database, the others wait for it
(`apps/server/internal/migrate`). Schema changes follow expand/contract (4.4), so that the previous build keeps running
with the new schema. Connections to `realtime` move over in a staggered way (5.8), sessions remain.

A new PostgreSQL image can bring a new version of ICU. PostgreSQL then writes a warning to the log for every list sorted
by name: `collation "name_order" has version mismatch`. No index depends on this collation (specification 5.6); it is
enough to update the version as the owner of the database: `ALTER COLLATION name_order REFRESH VERSION;`. Until then,
the lists sort by the rules of the new version.

`objectStore.replicas` applies from the first installation on (specification 7.1). Switching from one pod to a
distributed setup means moving the files, preferably in a maintenance window without uploads: run the sync into the
backup (`kubectl create job --from=cronjob/nacho-backup-files nacho-backup-files-manual`), suspend the automatic sync of
ArgoCD (as under "The database is wrong or lost"), delete the StatefulSet and volume of `nacho-object-store`, roll out
with `replicas: 4` and re-enable the sync, restart `api` so that it creates the bucket, and copy the files back as under
"The file storage is lost". On start, every pod of a distributed setup warns with
`Detected multi-drive local set host failure risk`; RustFS reports this for every distributed setup, it says nothing
about its layout.

Still open: during a rollout, every `api` pod serves only the web client files of its own build (specification 9,
"Client files across a release"). This must be solved before the second release.

## Rotating keys

A new value in OpenBao reaches the Secret at the next sync (`externalSecrets.refreshInterval`, one hour) or immediately
with

```sh
kubectl annotate externalsecret nacho-app force-sync="$(date +%s)" --overwrite
```

and reaches the pods only at their next start (`kubectl rollout restart deployment/<name>`). For each secret:

- `NACHO_SECRET_KEYS`: in three releases, because during a rollout pods of both versions run side by side (5.3). First
  add the new key at the end of the list, then move it to the front, and remove the old one only after 30 days; removing
  it earlier signs out everyone whose token is still encrypted with it.
- `NACHO_OIDC_CLIENT_SECRET` and `NACHO_KEYCLOAK_ADMIN_CLIENT_SECRET`: keycloak-config-cli enters the new value in the
  realm at the next sync; until the roles have been restarted, their requests to Keycloak fail.
- `vapidPrivateKey`: with a new key, every browser loses its subscription and subscribes again the next time the
  application is opened (7.1). Rotate only if the old one has become known.
- `cryptPassword` and `cryptSalt`: never rotate. The copy outside the cluster is encrypted with them; a new value would
  make it unreadable. If it must be done, create a new target with new keys and delete the old one only once the new one
  covers 30 days.
- Database passwords: CloudNativePG sets those of `nacho_app` and `keycloak` from their Secrets as soon as these change;
  afterwards restart the roles and Keycloak. This has not been rehearsed yet.

## Alerts

Every alert says in its description what it means; this section says where to look first. `critical` wakes someone up,
`warning` belongs to the next working day, `info` only goes on the dashboard (4.4). Nacho's logs are JSON, with
`requestId` per request and `traceId` if the request has a trace; with the `traceId`, Grafana finds the trace in Tempo.

| Alert | First |
|---|---|
| NachoDeploymentUnavailable | `kubectl describe deployment/<name>` and the events of the pods. For `nacho-clamd`, the logs of `freshclam`: without signatures that are at most two days old, `clamd` does not report ready |
| NachoStoreUnavailable, NachoStoreDegraded | `kubectl get pods -l app.kubernetes.io/component=object-store` (or `backup-store`) and the events of the pods. Kubernetes replaces a pod on a failed node only once the node carries the taint `node.kubernetes.io/out-of-service` or has been removed. Whatever a pod of a distributed setup missed, it catches up on by itself after it returns. If its volume lives only on the lost node (node-local StorageClass), the new pod stays `Pending` until the PVC and PV have been deleted (`kubectl delete pvc data-nacho-object-store-<n>`); it then starts with an empty drive, and the distributed setup fills it again |
| NachoMetricsMissing | Is the pod running? Does the NetworkPolicy let Prometheus in (`networkPolicies.monitoring`)? |
| NachoServerErrors | Logs of `api` with the level `ERROR`; the `requestId` from an error message in the client leads to the request |
| NachoSlowResponses | The traces of the slow route in Tempo show which query takes long; in addition, load and connections of PostgreSQL |
| NachoRateLimited | Which accounts are being throttled is in the log of `api`. A script, a bug in the client or limits that are too tight (5.7) |
| NachoNATSDisconnected, NachoEventsLost | Pods and logs of `nacho-nats`; the roles reconnect on their own |
| NachoSlowClients | Usually load on `realtime` or poor networks; look at it together with the number of connections |
| NachoRealtimeFull | The pods hold `realtime.maxConnections` connections and autoscaling adds no more: `kubectl get hpa nacho-realtime`. Raise `autoscaling.realtime.maxReplicas`; a higher limit needs more memory (around 120 KB per connection) |
| NachoPresenceFailing | Logs of `realtime`, `worker` and `nacho-nats`: the store is in NATS JetStream (5.8) |
| NachoJobsBehind | Backlog per queue on the dashboard; more `worker` pods help as long as PostgreSQL is not the bottleneck |
| NachoJobsNotCounted | Logs of `worker`; usually it cannot reach the database |
| NachoJobsDiscarded | What the job was supposed to do is in 5.9. The table `river.river_job` shows the error of the last attempt (`errors` of the rows with `state = 'discarded'`). If `file_scan` fails with `object does not exist`, the object of a file that is waiting for its scan is missing: restore it from the backup (The file storage is lost); the key is in `files.object_key`. Until then the file stays blocked, `file_cleanup` re-enqueues the scan each time it is given up, and the alert goes silent only once the object is back or the message has been deleted |
| NachoScansFailing | Logs of `nacho-clamd` and `worker`; new files stay blocked until then |
| NachoBackupJobFailed, NachoBackupOverdue | `kubectl logs job/<last job of the CronJob>`; repeat the run with `kubectl create job --from=cronjob/<name> <name>-manual`. If `kubectl get cronjobs` shows it as suspended (`SUSPEND True`), no run has failed: re-enable it with `kubectl patch cronjob <name> -p '{"spec":{"suspend":false}}'` |
| NachoRestoreCheckOverdue | Likewise for `nacho-restore-check`. A copy `nacho-restore-copy` that an aborted run left behind is removed by the next run itself at its start; until then it occupies a volume |
| NachoDatabaseBackupOverdue, NachoDatabaseBackupFailed | `kubectl get backups` and the status of the most recent one; logs of the plugin in `cnpg-system`. After the first installation and after a rebuild, Overdue fires until the first full backup exists: trigger it right away (First installation, step 5) |
| NachoWALArchivingFailing | Does PostgreSQL reach the backup storage (`kubectl get pods -l app.kubernetes.io/component=backup-store`)? Is there space left there? Otherwise the WAL fills the volume of the database |
| NachoSignInErrors | The events of the realm (30 days): who, from where, which error (5.3). The admin console is not reachable in production (`keycloak.exposeAdmin: false`); `kcadm.sh` in the pod reads them with the admin credentials from the pod's environment, without printing them (command below the table) |

The sign-in errors since early today (UTC), read in the Keycloak pod:

```sh
kubectl exec deploy/nacho-keycloak -c keycloak -- sh -c '
  kc=/opt/keycloak/bin/kcadm.sh; conf=/tmp/kcadm.config
  $kc config credentials --config $conf --server http://localhost:8080 --realm master \
    --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" >/dev/null 2>&1 &&
  $kc get events --config $conf -r nacho -q type=LOGIN_ERROR -q dateFrom=$(date -u +%F) \
    --fields time,type,clientId,ipAddress,error --limit 100
  rm -f $conf'
```

## Restore

What the backup contains and how often is in 7.4. Three cases:

### The database is wrong or lost

An operating error, a broken migration or a lost volume: the cluster `nacho-postgres` is rebuilt from the backup, to a
point in time within the last `backup.retentionDays` days (default 30). For a point in time within the last 30 days,
files do not need to be restored: an object is never overwritten and is removed only 30 days after deletion, so the
database finds every file it references (7.4). If the point in time is further back, see step 4.

If the environment runs through ArgoCD with automatic sync, suspend it first (remove `spec.syncPolicy.automated` from
the Application or `argocd app set nacho --sync-policy none`) and re-enable it only after step 3. Otherwise ArgoCD
resets the number of pods and immediately recreates the deleted cluster, empty, from the old values; the recovery from
the backup then no longer takes effect, because it applies only at creation.

1. Decide on the point in time, shortly before the error. Shut down the application and Keycloak so that nobody writes
   anymore; Keycloak goes back too, because its database is in the same cluster:
   ```sh
   kubectl scale deployment nacho-api nacho-realtime nacho-worker nacho-keycloak --replicas=0
   ```
   With autoscaling, first set `autoscaling.<role>.enabled: false` and `replicas: 0` in the values of the environment
   and roll out; otherwise the autoscaler starts the pods again.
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
4. Roll out and wait until the cluster is ready (`kubectl get cluster nacho-postgres`). The rollout brings back Keycloak
   and the application with the number of pods from the values, all at once; with autoscaling, revert the values from
   step 1 and roll out once more. Whatever happened after the point in time no longer applies: messages,
   registrations, sign-ins, including deleted Spaces. Deleted accounts stay deleted: a marker in the file storage
   records every deletion, and on start `worker` restarts every deletion that the database has forgotten, at Keycloak
   as well (specification 7.4). In the seconds until then, such an account can still sign in; the restarted deletion
   ends this session too. If the log of `worker` then shows
   `a deletion done again leaves a space without an active owner`, the named Space no longer has an active owner; give
   a member the role `owner` there (`memberships.role`).

   If the point in time is more than 30 days back, the file storage has already removed objects that the database
   references again; their messages show them as unavailable. They are in the backup under `nacho-files/deleted/<day>`:
   copy back the days from the point in time onward as under "The file storage is lost", only those with `deleted/`.
5. Run a full backup right away, as during the first installation: otherwise the new folder has none until the night,
   and `NachoDatabaseBackupOverdue` fires. Then the restore check.
6. The values under `postgres.recovery` stay in place; they take effect only at creation. Delete the old folder of the
   backup (`s3://nacho-db/nacho-postgres/`) only once the new one covers 30 days.

### The file storage is lost

The sync has every file in `nacho-files/current` and whatever disappeared since then in `nacho-files/deleted/<day>`.
With rclone, from a pod that reaches both storages, copy everything back into the bucket of the files, first the deleted
objects, then the latest state; existing objects stay as they are:

```sh
rclone copy backup:nacho-files/deleted/<day> files:nacho --ignore-existing   # per day
rclone copy backup:nacho-files/current files:nacho --ignore-existing
```

The remotes `backup:` and `files:` are set up as in the CronJob `nacho-backup-files`; use it as a template
(`kubectl get cronjob nacho-backup-files -o yaml`). Files that were uploaded after the last sync are lost; their
messages show them as unavailable. If one of them was still waiting for its scan, `file_scan` keeps trying, and
NachoJobsDiscarded fires until the message has been deleted. Objects that no row points to anymore do no harm.

### The cluster is lost

Only the copy outside the cluster helps (`backup.offsite`). It is encrypted with rclone crypt; CloudNativePG cannot read
it like that. The procedure, proposed and not rehearsed:

1. From an operations machine, fetch the copy, decrypted, into an S3 storage that the new cluster reaches. The remote
   `offsite:` is set up as in the CronJob `nacho-backup-offsite` (crypt on top of the target, with `cryptPassword` and
   `cryptSalt` from the vault), `restore:` is the new storage:
   ```sh
   rclone copy offsite:nacho-db restore:nacho-db
   rclone copy offsite:nacho-files restore:nacho-files
   ```

   The copy is a mirror: if the backup in the cluster was emptied or damaged before the loss, the next run has carried
   that over, and only the object lock still keeps the old states, as earlier versions. In that case copy with
   `--s3-version-at "<point in time before the damage>"`; rclone then reads the versions that were current at that
   point in time.
2. Set up a new cluster as during the first installation, with the same entries in OpenBao. The backup initially points
   to the storage from step 1 (`backup.store.enabled: false`, `backup.store.external.endpoint`, its credentials in
   `nacho/nacho-backup-store`), and the database cluster is created from it as above from step 3 on, without
   `targetTime`: CloudNativePG replays all the WAL that the copy has. At most the last hour is missing.
3. Fetch the files from `nacho-files` into the new file storage as above.

Rehearsed locally: the restore into a copy every week (`nacho-restore-check`, `task test:restore`) and, once by hand,
the cluster that the chart creates with `postgres.recovery`, as a copy next to the running one. It held the state up to
the point in time and nothing after it, the three logins logged in with the passwords from their Secrets, the Keycloak
realm was there, and WAL and full backup went to the new folder. Not rehearsed are removing and recreating
`nacho-postgres` itself and the path from the copy outside the cluster.
