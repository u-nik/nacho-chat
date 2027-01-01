---
title: Updates and maintenance
description: Update Nacho, help people who cannot sign in, find the cause of a problem, and uninstall Nacho, with Docker Compose or Kubernetes.
---

## Update

Read the [release notes](https://github.com/u-nik/nacho-chat/releases) of every release between yours and the new one: they say if a release needs something from you. Make sure that the last [backup](./backup.md) succeeded.

### Docker Compose

```sh
curl -fLO https://github.com/u-nik/nacho-chat/releases/latest/download/compose.yaml
docker compose pull
docker compose up --detach --wait --force-recreate
```

Nacho stands still for about a minute. People stay signed in, and their windows connect again by themselves.

### Kubernetes

```sh
helm upgrade nacho oci://ghcr.io/u-nik/nacho-chat/nacho --namespace nacho --values values.yaml
kubectl rollout status deployment/nacho-api --namespace nacho
```

The pods change one after the other, and the first new one brings the database up to date. An update of the media server ends the calls that are running.

With the [production profile](./production.md#the-production-profile), delete the folder `nacho`, fetch the new chart and upgrade with the command from there: every version brings its own profile.

### Back to the release before

Only the release directly before the current one fits the changed database. Nothing that people wrote is lost.

- Docker Compose: fetch `compose.yaml` from `https://github.com/u-nik/nacho-chat/releases/download/v<version>/compose.yaml` and start it as with an update.
- Kubernetes: `helm history nacho --namespace nacho` shows the revisions, `helm rollback nacho <revision> --namespace nacho` goes back.

After a restore of the database, do not use `helm rollback`, which would also take back the name of the backup. Run `helm upgrade` with the older `--version` instead; with the production profile, fetch the older chart with `helm pull … --version` first.

### Check the signature

Images and chart are signed with [cosign](https://docs.sigstore.dev/cosign/system_config/installation/). To check a release before you install it:

```sh
version=1.0.0
for artifact in server nacho; do
  cosign verify "ghcr.io/u-nik/nacho-chat/$artifact:$version" \
    --certificate-identity "https://github.com/u-nik/nacho-chat/.github/workflows/release.yml@refs/tags/v$version" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com
done
```

## Accounts

These commands help people who cannot help themselves. With Docker Compose, they start like this:

```sh
docker compose exec api /app/nacho account create anna@example.com
```

With Kubernetes, like this:

```sh
kubectl exec deploy/nacho-api -c api --namespace nacho -- /app/nacho account create anna@example.com
```

| Command | What it does |
| --- | --- |
| `account create <address>` | Creates an account and sends a link to set the password. The link is valid for 30 minutes; after that, the person asks for a new one on the sign-in page. |
| `account remove-second-factor <address>` | Removes one-time codes, passkeys and recovery codes, for somebody who lost all of them. Make sure first that it is really this person who asks. |
| `account end-sessions <address>` | Signs the account out everywhere and disconnects its applications, for a lost or stolen device. |

If others keep trying passwords for an account, it is locked for up to 15 minutes. The person can still sign in with a browser they used before, or set a new password.

## If something does not work

First look at what does not run, and at its log:

| | Docker Compose | Kubernetes |
| --- | --- | --- |
| Overview | `docker compose ps --all` | `kubectl get pods --namespace nacho` |
| Log | `docker compose logs api` | `kubectl logs deploy/nacho-api --namespace nacho` |

`api` answers the browsers, `realtime` delivers new messages at once, and `worker` sends emails, checks files and does everything else in the background.

| What you see | What to do |
| --- | --- |
| After an update, the new version does not start | The log of the step `migrate` names the reason: `docker compose logs migrate`, or `kubectl logs <pod> -c migrate`. With `lock timeout`, wait: with Kubernetes it is tried again by itself, with Docker Compose start the update again. Otherwise go back to the release before. |
| New messages appear only after reloading | `realtime` or NATS does not run, or a proxy in front of Nacho does not let WebSockets through. |
| An upload stops at large files | A proxy in front of Nacho limits the size or the time. Allow 1 GB and 15 minutes. |
| Uploads fail altogether | The storage for files is full or does not run. |
| The search finds no parts of words, although OpenSearch is switched on | OpenSearch does not run, or `worker` is still building its index. The logs of `worker` and OpenSearch name the reason. |
| Nobody can sign in, although the password is right | With Kubernetes, `api.trustedProxies` is [too low](./production.md#tell-nacho-how-many-proxies-stand-in-front-of-it). |
| An error message shows an ID | Search the log of `api` for this ID. |

### A space is full

A space holds 5 GB of files, and up to 10 GB together with the deleted ones. If one space needs more, raise its limit in the database, here to 10 GB for the space with the address `acme`:

```sh
docker compose exec postgres psql --username postgres nacho \
  --command "update spaces set file_quota = 10 * 1024^3 where slug = 'acme'"
```

With Kubernetes, the command begins with `kubectl exec service/nacho-postgres-rw -c postgres --namespace nacho -- psql nacho`. The limit counts from the next upload on. Make sure that the volume of the files has room for twice as much.

### A volume is full

Never delete files in the volumes by hand, neither those of the database nor those of the storage. Make the volume larger:

- Docker Compose: more space on the disk of the server. `docker system df` shows what Docker uses, `docker image prune --all` removes every image that no container uses, such as those of earlier versions.
- Kubernetes, database: raise `postgres.storage.size` and run `helm upgrade`. If the database has already stopped, also enlarge its volume, with several instances each of them: `kubectl patch pvc nacho-postgres-1 --namespace nacho --patch '{"spec": {"resources": {"requests": {"storage": "40Gi"}}}}'`.
- Kubernetes, files and backup: enlarge the volumes `data-nacho-object-store-0` and `data-nacho-backup-store-0` in the same way. Leave the size in `values.yaml` as it is, because Kubernetes refuses to change it.
- Kubernetes, OpenSearch: raise `opensearch.storage.size`, delete the old volume with `kubectl delete statefulset nacho-opensearch --namespace nacho`, and run `helm upgrade`. Nacho builds the index again from the database, and finds no parts of words until then.

For the database, the files and the backup, the StorageClass has to allow it (`kubectl get storageclass`, column `ALLOWVOLUMEEXPANSION`).

### A new major version of PostgreSQL

The release notes say when a release brings one.

With Docker Compose, the new PostgreSQL cannot read the old data. Stop Nacho with `docker compose stop api realtime worker`, make a [backup](./backup.md#docker-compose), and restore it with the `compose.yaml` of the new release instead of the saved one.

With Kubernetes, the database is converted during the update, and there is no way back except a restore:

1. Stop Nacho: `kubectl scale deployment nacho-api nacho-realtime nacho-worker --replicas=0 --namespace nacho`
2. Make a full backup, as in step 5 of [the setup](./backup.md#set-up-the-backup).
3. Give `backup.serverName` a new name in `values.yaml`, and update.
4. Make another full backup.

To choose the day yourself, enter the image so far in `image.postgres` until then.

## Uninstall

### Docker Compose

`docker compose down` stops Nacho and keeps all data. `docker compose down --volumes` also deletes the database, the files and the certificates, and cannot be undone.

### Kubernetes

```sh
helm uninstall nacho --namespace nacho
```

This keeps the data: the database, which goes on running, the volumes of the files and of the backup, and the generated Secrets. Only the volume of OpenSearch goes, because Nacho can make its content again. If you install the chart again with the same name in the same namespace and with the same values, everything is there again. Under another name, set `fullnameOverride: nacho`, and hand what stayed over to the new name first:

```sh
for kept in cluster/nacho-postgres objectstore/nacho-backup secret/nacho-backup-region; do   # the last two: with backup
  kubectl annotate "$kept" --namespace nacho --overwrite meta.helm.sh/release-name=<new name>
done
```

If the backup goes into the storage of the chart, as in the production profile, that storage is gone meanwhile, and the volume of the database fills up. For more than a few days, stop the database. Start it again with `off` in place of `on` right before you install the chart again:

```sh
kubectl annotate cluster nacho-postgres --namespace nacho --overwrite cnpg.io/hibernation=on
```

To delete everything, which cannot be undone, delete the database and then the namespace, if nothing else runs in it:

```sh
kubectl delete cluster nacho-postgres --namespace nacho
kubectl delete namespace nacho
```

Buckets outside the cluster stay; delete them at their provider.

## Related pages

- [Backup and restore](./backup.md)
- [Settings](./settings.md)
- [Troubleshooting](../reference/troubleshooting.md) for the people who use Nacho
