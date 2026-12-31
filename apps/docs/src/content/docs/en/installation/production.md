---
title: Production on Kubernetes
description: Run Nacho on several servers with the production profile of the Helm chart, size it, and use databases and storages you already have.
---

The [simple installation](./kubernetes.md) runs one pod per component. This page is for installations that have to survive the loss of a server, or that use data stores you already run.

## The production profile

The chart brings a file `values-production.yaml` that switches on what production needs:

- two pods per role and two instances of PostgreSQL, three nodes of NATS
- a [backup](./backup.md#kubernetes) of the database and the files
- the check of uploaded files for viruses, with ClamAV
- a limit per IP address before the sign-in, with Traefik
- NetworkPolicies, which close the pods of Nacho to the rest of the cluster

The cluster needs at least four nodes, a StorageClass that replicates its volumes, a network plugin that enforces NetworkPolicies, Traefik, cert-manager, and CloudNativePG with its [backup plugin](./backup.md#set-up-the-backup).

1. Fetch the chart, because Helm needs the profile as a file:

   ```sh
   helm pull oci://ghcr.io/u-nik/nacho-chat/nacho --untar
   ```

2. Check in which namespaces your cluster runs what the profile expects: Traefik in `traefik`, Prometheus in `monitoring` and CloudNativePG in `cnpg-system`. If a name is wrong, the pods cannot be reached. Name another one in `values.yaml`, `monitoring` and `postgresOperator` in the same way. For the Traefik of k3s:

   ```yaml
   networkPolicies:
     ingressController:
       namespaceSelector:
         matchLabels: { kubernetes.io/metadata.name: kube-system }
   ```

3. Decide before the first installation whether the files are spread across several nodes (`objectStore.replicas: 4`). One pod cannot become four later without moving the files.

4. Install or upgrade with the profile first and your own values after it. Use this command for every later change as well:

   ```sh
   helm upgrade --install nacho ./nacho --namespace nacho \
     --values nacho/values-production.yaml --values values.yaml
   ```

The [example](https://github.com/u-nik/nacho-chat/blob/main/docs/values.example.yaml) shows the values of a large installation, with autoscaling, monitoring and External Secrets.

## Sizes

| Component | Pods (profile / simple) | Memory requested per pod | Memory limit per pod |
| --- | --- | --- | --- |
| `api` | 2 / 1 | 128 MB | 512 MB |
| `realtime` | 2 / 1 | 128 MB | 1 GB |
| `worker` | 2 / 1 | 384 MB | 768 MB |
| PostgreSQL | 2 / 1 | 512 MB | 2 GB |
| NATS | 3 / 1 | 400 MB | 832 MB |
| Files | 1 / 1 | 256 MB | 1 GB |
| ClamAV | 2 / none | 2.1 GB | 6 GB |
| Backup | 1 / none | 256 MB | 1 GB |
| OpenSearch, if you [switch it on](#opensearch) | 1 / 1 | 2 GB | 2 GB |

Together, the profile requests about 2 CPU cores and 8 GB of memory, the simple installation about 1 core and 2 GB. One pod of `realtime` holds 5,000 connections, one for each open window of Nacho.

The database gets 20 GB per instance, the files 20 GB and the backup 100 GB. A space needs up to twice its limit of 5 GB, because deleted files count for 30 days. A volume can grow later only if its StorageClass allows it.

## Tell Nacho how many proxies stand in front of it

Nacho slows down whoever enters wrong passwords again and again. To refuse only the address they come from, it has to know how many proxies a request passes:

| In front of Nacho | `api.trustedProxies` |
| --- | --- |
| You are not sure, or the ingress controller sees the address of a node instead of the browser's | `0`, the default |
| Only the ingress controller, and it sees the browser's address (`externalTrafficPolicy: Local` or the PROXY protocol) | `1` |
| Another proxy or CDN in front of it, which the ingress controller trusts | `2`, and with the profile also `signInRateLimit.ipDepth: 1` |

With `0`, nobody is refused; after too many wrong passwords, every attempt takes two seconds. If in doubt, leave it there: a number that is too low takes everybody for one address, and then anybody can lock everybody out.

To check the number, let a script enter wrong passwords for an address without an account:

```sh
while sleep 0.2; do
  curl --silent --output /dev/null --write-out '%{http_code}\n' https://chat.example.com/auth/sign-ins \
    --header 'Origin: https://chat.example.com' --header 'X-Nacho-Csrf: 1' --header 'Content-Type: application/json' \
    --data '{"email":"nobody@example.com","password":"a wrong password"}'
done
```

After about 30 answers per pod, nearly all are `429`; if they stay `401`, the number is `0` or too high. While the script runs, sign in from another network, such as a phone without Wi-Fi. If that is refused, the number is too low.

The addresses of [webhooks](../integrations/webhooks.md) contain their secret. If your proxies write access logs, leave out the paths under `/hooks/`.

## OpenSearch

With OpenSearch, the search also finds [parts of words](../messages/search.md#parts-of-words) and stays fast with many millions of messages. Neither the profile nor the simple installation switches it on:

```yaml
opensearch:
  enabled: true
```

- It holds a copy of the text of all messages and nothing else, made from the database. So it needs no backup, and after a restore Nacho makes the copy again by itself. Encrypt its volume like that of the database.
- A million short messages take about 0.3 GB, longer ones more. Leave as much room again, because OpenSearch needs it now and then to tidy up. The volume has 20 GB (`opensearch.storage.size`).
- It is one pod. While it does not run, PostgreSQL searches, without parts of words, and nothing is lost. The same holds while Nacho builds the index anew, as some updates do.
- Half of its memory limit goes to OpenSearch itself. The 2 GB are enough for about ten million short messages. For more, raise `opensearch.resources`.

### An OpenSearch you already run

Version 2.15 or newer, with one node or several. Elasticsearch does not work.

```yaml
externalOpensearch:
  url: https://opensearch.example.com:9200
```

1. Create a role that may do everything with the indexes of Nacho and nothing else:

   ```sh
   curl --user admin --request PUT https://opensearch.example.com:9200/_plugins/_security/api/roles/nacho \
     --header 'Content-Type: application/json' --data '{
       "cluster_permissions": ["indices:data/write/bulk"],
       "index_permissions": [{"index_patterns": ["nacho-messages*"], "allowed_actions": ["indices_all"]}]
     }'
   ```

2. Create a user with this role, and put its `username` and `password` into the Secret `nacho-opensearch`. Let nobody else read these indexes, because they hold the text of all messages, private ones included.

3. Keep OpenSearch from noting down what people search for:

   ```sh
   curl --user admin --request PUT https://opensearch.example.com:9200/_cluster/settings \
     --header 'Content-Type: application/json' --data '{"persistent": {
       "search.insights.top_queries.latency.enabled": false,
       "search.insights.top_queries.cpu.enabled": false,
       "search.insights.top_queries.memory.enabled": false
     }}'
   ```

   An older version refuses a setting it does not know as “not recognized”. Leave that one out. If OpenSearch logs slow searches or every access, leave out the indexes of Nacho there.

If several installations share one OpenSearch, give each its own `externalOpensearch.indexPrefix` and the role the names that begin with it. If a certificate authority of your own signed the certificate of OpenSearch, add it to `extraCA`.

If you switch OpenSearch off again or change the prefix, delete the previous indexes there yourself: `nacho-messages*`, or with a prefix of your own `<prefix>-messages*`. They still hold the text of the messages.

## Data stores of your own

Each data store of the chart can be replaced by a service you already run. You then back it up yourself. For OpenSearch, see [above](#an-opensearch-you-already-run).

### PostgreSQL

Version 17 or 18 with UTF-8 and ICU. Create the database and two roles:

```sql
create role nacho_migrate login password '…';
create role nacho_app login password '…';
create database nacho owner nacho_migrate encoding 'UTF8' template template0;
grant connect on database nacho to nacho_app;
```

```yaml
postgres:
  enabled: false
  external:
    host: postgres.example.com
```

The passwords stand in the Secrets `nacho-db-migrate` and `nacho-db-app`, each with `username` and `password`. `nacho_app` must not be a superuser, bypass row-level security, or be a member of `nacho_migrate`.

The server has to allow enough connections, 134 for the simple installation and 215 for the profile. If you change the number of pods or `database.poolSize`, calculate anew:

```text
(api pods + 1)      × (api.database.poolSize + 1)
+ (realtime pods + 1) × (realtime.database.poolSize + 1)
+ (worker pods + 1)   × (worker.database.poolSize + 2)
+ 20
```

PgBouncer works only in session mode, and has to let `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` through (`track_extra_parameters`, from version 1.26).

### Storage for files

An S3 service that addresses buckets by path and supports conditional writes, as AWS S3 does.

```yaml
objectStore:
  enabled: false
  bucket: nacho
  region: eu-central-1
  external:
    endpoint: https://s3.example.com
```

- Create the bucket, and allow `https://chat.example.com` the method `PUT` with the headers `content-type` and `if-none-match` in its CORS rules.
- Put `accessKey` and `secretKey` into the Secret `nacho-object-store`. Give this key to Nacho alone: whoever can write to the bucket can change the web client.
- Watch how full the bucket is. When nothing more fits, uploads fail.

### NATS

A NATS server with JetStream in memory.

```yaml
nats:
  enabled: false
externalNats:
  url: tls://nats.example.com:4222
  auth: password      # or credentials, none
  replicas: 3         # its number of nodes
```

The Secret `nacho-nats` holds `username` and `password`, or `credentials` with the content of a credentials file. Let nobody but Nacho use these subjects, because every message passes through them:

- Publish and subscribe: `evt.>`, `acct.*`, `typ.>`, `pres.*`, `sess.*.ended`, `tok.*.ended`
- Publish: `$JS.API.INFO`, `$JS.API.STREAM.INFO.KV_presence`, `$JS.API.STREAM.CREATE.KV_presence`, `$JS.API.STREAM.UPDATE.KV_presence`, `$JS.API.DIRECT.GET.KV_presence.>`, `$KV.presence.>`
- Subscribe: `_INBOX.>`

## Secrets

The chart generates what is missing before each installation and upgrade, and never changes a Secret that exists. These are all of them, for those who create them themselves or take them from a vault with External Secrets (`externalSecrets.enabled`):

| Secret | Fields | Generated |
| --- | --- | --- |
| `nacho-app` | `NACHO_SECRET_KEYS`: 32 random bytes in Base64 | Yes |
| `nacho-db-app`, `nacho-db-migrate` | `username` (`nacho_app`, `nacho_migrate`), `password` | Yes |
| `nacho-nats` | `username`, `password`, `routePassword`, only letters and digits | Yes |
| `nacho-object-store`, `nacho-backup-store` | `accessKey`, `secretKey` | Yes, for the storages of the chart |
| `nacho-opensearch` | `username`, only letters, digits and `.` `_` `-`, and `password` | Yes, for the OpenSearch of the chart |
| `nacho-push` | `vapidPrivateKey`: 32 random bytes in base64url | Yes |
| `nacho-captcha` | `hmacKey` | Yes |
| `nacho-calls` | `apiKey`, `apiSecret` with at least 32 characters, only letters and digits | Yes, for the media server of the chart |
| `nacho-smtp` | `username`, `password` | No |
| `nacho-identity-providers` | `googleClientSecret`, `microsoftClientSecret`, one field per provider | No |
| `nacho-backup-offsite` | `accessKey`, `secretKey`, `cryptPassword`, `cryptSalt` | No |

Do not delete a Secret to change it: change its value and restart the pods. For `NACHO_SECRET_KEYS`, put the new key in front of the old one, separated by a comma, and keep the old one: secrets of integrations stay sealed with it. With several pods, first add it at the end, and move it to the front with the next restart.

For `nacho-nats`, replace all pods of NATS at once, because its nodes do not accept each other with different passwords. New messages do not appear by themselves until everything runs again:

```sh
kubectl delete pod --namespace nacho --selector app.kubernetes.io/name=nats,app.kubernetes.io/instance=nacho
kubectl rollout restart deployment/nacho-api deployment/nacho-realtime deployment/nacho-worker --namespace nacho
```

## Monitoring

With the Prometheus Operator and Grafana in the cluster, `observability.podMonitors`, `observability.alertRules` and `observability.dashboard` bring metrics, alerts and a dashboard. Every alert says in its description what it means.

## Related pages

- [Backup and restore](./backup.md)
- [Updates and maintenance](./maintenance.md)
- [Calls](./calls.md)
