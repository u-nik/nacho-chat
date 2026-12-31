---
title: Backup and restore
description: Back up the database, the files and the keys of an installation with Docker Compose or Kubernetes, and restore them.
---

A backup of Nacho has three parts: the database, the uploaded files, and the passwords and keys. The index of [OpenSearch](./production.md#opensearch) is not one of them: Nacho makes it again from the database. Set it up before people rely on Nacho, keep a copy in another place, and try the restore once.

## Docker Compose

### Back up

1. Save this as `backup.sh` next to `compose.yaml` and make it executable with `chmod +x backup.sh`:

   ```sh
   #!/bin/sh
   set -eu
   umask 077
   cd "$(dirname "$0")"
   day=backup/$(date +%F)
   target=backup/unfinished
   trap 'rm -rf "$target"' EXIT
   rm -rf "$target"
   mkdir -p "$target"
   for file in .env nacho.env compose.yaml compose.override.yaml backup.sh; do
     [ ! -e "$file" ] || cp "$file" "$target/"
   done
   # First the database, then the files: so every file the database knows is there.
   docker compose exec -T postgres pg_dump --username postgres --format custom nacho > "$target/nacho.dump"
   # Twice if need be: a file that Nacho removes at this moment ends the first try.
   save_files() {
     docker compose exec -T object-store tar -cf - -C /data --exclude ./.rustfs.sys/tmp . > "$target/files.tar"
   }
   save_files || save_files
   # Only a complete backup gets its date as a name.
   rm -rf "$day"
   mv "$target" "$day"
   # Keep three days.
   find backup -mindepth 1 -maxdepth 1 -mtime +2 -exec rm -r {} +
   ```

2. Run it every night, for example with this line in the crontab of a user who may use Docker (`crontab -e`):

   ```text
   0 2 * * * /srv/nacho/backup.sh
   ```

3. Copy the folder `backup` to another machine every day, and keep the copies there as long as you like. It contains all messages and all keys, so protect it like the server itself.

People can use Nacho during the backup. Each day takes as much space as the database and all files together. Look now and then whether last night has a folder: if something went wrong, it is missing, and cron sends you the error if the server can send emails.

### Restore

On a new server, or after `docker compose down --volumes` on the old one, which deletes what is still there:

1. Copy one day of the backup into an empty folder and change into it. It has to contain `.env` and `compose.yaml`.

2. Restore the database and the files, and start Nacho:

   ```sh
   docker compose up --detach --wait postgres
   docker compose exec -T postgres pg_restore --username postgres --dbname nacho --exit-on-error < nacho.dump
   docker compose run --rm --no-deps -T --entrypoint tar object-store -xf - -C /data < files.tar
   docker compose up --detach --wait
   ```

3. Set up the nightly backup again, as in step 2 of [the backup](#back-up).

Everything is as it was at the time of the backup. People stay signed in.

## Kubernetes

The chart backs up into an S3 storage: the database continuously, so that at most a few minutes are lost, and the files every hour. Once a week it restores the database into a copy and checks it. It keeps everything for 30 days (`backup.retentionDays`). If one space holds more than 200,000 files, give the hourly backup more memory in `backup.jobResources`.

### Set up the backup

1. Create two buckets, `nacho-db` and `nacho-files`, at an S3 service outside the cluster, and a key that may read and write both. Give it to Nacho alone.

2. Install the backup plugin of CloudNativePG. It needs cert-manager.

   ```sh
   helm install barman-cloud plugin-barman-cloud --repo https://cloudnative-pg.github.io/charts --version 0.9.0 \
     --namespace cnpg-system --wait
   ```

3. Create the Secret with the key:

   ```sh
   kubectl create secret generic nacho-backup-store --namespace nacho \
     --from-literal=accessKey='…' --from-literal=secretKey='…'
   ```

4. Add this to `values.yaml` and run [`helm upgrade`](./kubernetes.md#decide-who-may-register). With one instance of PostgreSQL, Nacho stands still for up to five minutes, because the database restarts.

   ```yaml
   backup:
     enabled: true
     store:
       enabled: false
       external:
         endpoint: https://s3.example.com
         region: eu-central-1
   ```

5. Do not wait for the first night, and make a full backup. Save this as `full-backup.yaml`:

   ```yaml
   apiVersion: postgresql.cnpg.io/v1
   kind: Backup
   metadata:
     generateName: nacho-full-
     namespace: nacho
   spec:
     cluster:
       name: nacho-postgres
     method: plugin
     pluginConfiguration:
       name: barman-cloud.cloudnative-pg.io
   ```

   These commands make a new full backup each time you run them:

   ```sh
   kubectl config set-context --current --namespace nacho
   backup=$(kubectl create -f full-backup.yaml --output name)
   kubectl wait "$backup" --for=jsonpath='{.status.phase}'=completed --timeout=10m
   ```

6. Back up the files as well, and let the chart check that everything can be restored, which takes about ten minutes:

   ```sh
   kubectl create job nacho-files-first --from=cronjob/nacho-backup-files
   kubectl create job nacho-check-first --from=cronjob/nacho-restore-check
   kubectl wait job/nacho-files-first job/nacho-check-first --for=condition=complete --timeout=1h
   ```

The commands on the rest of this page also expect that `nacho` is the current namespace.

### Keep the Secrets

The passwords and keys exist only in the cluster. Save them, and repeat it when you switch on a new function:

```sh
kubectl get secrets --selector app.kubernetes.io/component=generated-secret --output json \
  | jq 'del(.items[].metadata | .uid, .resourceVersion, .creationTimestamp, .managedFields)' > nacho-secrets.json
```

Put the file into a password manager or another safe place, together with `values.yaml` and the Secrets you created yourself. Without the key in `nacho-app`, everybody is signed out after a restore, and one-time codes and the secrets of integrations are lost.

### Restore the database

After a mistake or a lost volume. The files need nothing if the moment lies within the last 30 days, because Nacho keeps deleted files that long. For an earlier one, also copy every folder `nacho-files/deleted/<day>` since then back, as in step 2 of [Restore the files](#restore-the-files). With ArgoCD, switch off its automatic sync first.

1. Stop Nacho, and make sure that the backup reaches the moment you want back:

   ```sh
   kubectl scale deployment nacho-api nacho-realtime nacho-worker --replicas=0
   kubectl get backups
   kubectl exec service/nacho-postgres-rw -c postgres -- psql nacho --command 'select pg_switch_wal()'
   kubectl exec service/nacho-postgres-rw -c postgres -- psql nacho \
     --command "select count(*) from pg_ls_archive_statusdir() where name like '%.ready'"
   ```

   A backup from before that moment, but made since the last restore, has to show `completed`. The last command counts what the database has not yet handed over to the backup, and has to show `0`; otherwise wait a minute and repeat it. As long as one of the two is missing, do not go on: the next step deletes the only copy.

   If the database is already lost, the last command has no answer. Then restore the latest state.

2. Delete the database. The backup stays.

   ```sh
   kubectl delete cluster nacho-postgres
   ```

3. Say in `values.yaml` where the backup is and which moment you want back. The new database writes its backup under a new name.

   ```yaml
   postgres:
     recovery:
       enabled: true
       serverName: nacho-postgres      # the name so far
       targetTime: "2026-12-06 09:55:00+01:00"
   backup:
     serverName: nacho-postgres-2      # a new name
   ```

   Without `targetTime`, you get the latest state.

4. Run [`helm upgrade`](./kubernetes.md#decide-who-may-register). After one or two minutes, `kubectl get cluster nacho-postgres` shows a healthy database, and the pods start. A role with autoscaling has to be started by hand: `kubectl scale deployment nacho-worker --replicas=1`, likewise the others.

5. Make a full backup at once, as in step 5 of [the setup](#set-up-the-backup).

Leave the values under `recovery` as they are; they count only when the database is created. At the next restore, `recovery.serverName` is `nacho-postgres-2`, and `backup.serverName` gets a third name.

Accounts that were deleted after the chosen moment are deleted again by themselves. Tokens of bots that were revoked after it are valid again: revoke them once more.

### Restore the files

If the storage for files is lost:

1. Stop the hourly backup, so that it does not take the empty storage for the new state. Wait until `kubectl get cronjob nacho-backup-files` shows `0` under `ACTIVE`.

   ```sh
   kubectl patch cronjob nacho-backup-files --patch '{"spec": {"suspend": true}}'
   ```

2. Copy everything back:

   ```sh
   kubectl create job nacho-restore-files --from=cronjob/nacho-backup-files --dry-run=client --output yaml \
     | kubectl patch --local --filename - --type json --output yaml --patch '[{"op": "replace",
         "path": "/spec/template/spec/containers/0/command",
         "value": ["rclone", "copy", "backup:nacho-files/current", "files:nacho", "--ignore-existing"]}]' \
     | kubectl create --filename -
   kubectl wait job/nacho-restore-files --for=condition=complete --timeout=6h
   ```

3. If a backup has already run with the empty storage, the files are in `nacho-files/deleted/<day>`. Then repeat step 2 with `backup:nacho-files/deleted/<day>` and another name for the job.

4. Only when `kubectl wait` has said `condition met` for every copy, switch the backup on again. Otherwise it would take what is still missing for deleted. `kubectl logs job/nacho-restore-files` names the reason if a job failed.

   ```sh
   kubectl patch cronjob nacho-backup-files --patch '{"spec": {"suspend": false}}'
   ```

### Restore a lost cluster

1. [Prepare the new cluster](./kubernetes.md#prepare-the-cluster), with the backup plugin, and create the namespace.
2. Create the Secrets: `kubectl apply -f nacho-secrets.json`, then `nacho-smtp`, `nacho-backup-store` and any other you created yourself.
3. Add `postgres.recovery` and a new `backup.serverName` to `values.yaml` as above, without `targetTime`.
4. Run `helm install` as for the first installation, and restore the files at once.
5. Make a full backup, as in step 5 of [the setup](#set-up-the-backup).

### A backup storage in the cluster

Without `backup.store.enabled: false`, as in the [production profile](./production.md#the-production-profile), the chart runs a backup storage of its own in the cluster and needs no buckets. It does not survive the loss of the cluster. Add an encrypted copy at another place:

```yaml
backup:
  offsite:
    enabled: true
    endpoint: https://s3.example.com
    region: eu-central-1
    bucket: nacho-backup
```

- The Secret `nacho-backup-offsite` holds `accessKey` and `secretKey` of the target, and `cryptPassword` and `cryptSalt`, two long random strings. Nobody can read the copy without these two: keep them outside the cluster, and never change them.
- Switch on versioning for the bucket, and let it delete old versions after 30 days. The key must not be allowed to delete versions. Then the copy survives even if somebody takes over the cluster.
- To restore a lost cluster, first decrypt the copy into another S3 storage with [rclone](https://rclone.org/crypt/), a `crypt` remote with both strings over the bucket. Then continue as above, with that storage as `backup.store.external`.

#### The copy is refused

If the log of `nacho-backup-offsite` says `REFUSED`, the backup storage in the cluster has lost much of what the copy still holds. The job then deletes nothing in the copy. Find out why before you do anything else.

- If you deleted the data on purpose, for example with a shorter `backup.retentionDays`, let one run pass:

  ```sh
  kubectl create job nacho-offsite-once --from=cronjob/nacho-backup-offsite --dry-run=client --output yaml \
    | kubectl set env --local --filename - MAX_DELETE_PERCENT=100 --output yaml | kubectl create --filename -
  ```

- If the storage came back empty, make a full backup soon: until then, only the copy reaches back. Suspend the job (`kubectl patch cronjob nacho-backup-offsite --patch '{"spec": {"suspend": true}}'`), copy both folders back with rclone, and only then let it run again.

## Related pages

- [Updates and maintenance](./maintenance.md)
- [Production on Kubernetes](./production.md)
