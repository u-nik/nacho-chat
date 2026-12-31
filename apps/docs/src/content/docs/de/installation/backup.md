---
title: Sichern und wiederherstellen
description: Datenbank, Dateien und Schlüssel einer Installation mit Docker Compose oder Kubernetes sichern und wiederherstellen.
---

Eine Sicherung von Nacho hat drei Teile: die Datenbank, die hochgeladenen Dateien und die Passwörter und Schlüssel. Der Index von [OpenSearch](./production.md#opensearch) gehört nicht dazu: Nacho macht ihn aus der Datenbank neu. Richte sie ein, bevor sich Leute auf Nacho verlassen, bewahre eine Kopie an einem anderen Ort auf und probiere die Wiederherstellung einmal aus.

## Docker Compose

### Sichern

1. Speichere das als `backup.sh` neben `compose.yaml` und mach es mit `chmod +x backup.sh` ausführbar:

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
   # Erst die Datenbank, dann die Dateien: So ist jede Datei da, die die Datenbank kennt.
   docker compose exec -T postgres pg_dump --username postgres --format custom nacho > "$target/nacho.dump"
   # Notfalls zweimal: Eine Datei, die Nacho in diesem Moment entfernt, beendet den ersten Versuch.
   save_files() {
     docker compose exec -T object-store tar -cf - -C /data --exclude ./.rustfs.sys/tmp . > "$target/files.tar"
   }
   save_files || save_files
   # Nur eine vollständige Sicherung bekommt ihr Datum als Namen.
   rm -rf "$day"
   mv "$target" "$day"
   # Drei Tage aufbewahren.
   find backup -mindepth 1 -maxdepth 1 -mtime +2 -exec rm -r {} +
   ```

2. Lass es jede Nacht laufen, zum Beispiel mit dieser Zeile in der Crontab eines Benutzers, der Docker benutzen darf (`crontab -e`):

   ```text
   0 2 * * * /srv/nacho/backup.sh
   ```

3. Kopiere den Ordner `backup` jeden Tag auf einen anderen Rechner und behalte die Kopien dort, so lange du willst. Er enthält alle Nachrichten und alle Schlüssel, schütze ihn also wie den Server selbst.

Während der Sicherung können alle Nacho weiter benutzen. Jeder Tag braucht so viel Platz wie die Datenbank und alle Dateien zusammen. Sieh hin und wieder nach, ob es für die letzte Nacht einen Ordner gibt: Ging etwas schief, fehlt er, und cron schickt dir den Fehler, wenn der Server E-Mails verschicken kann.

### Wiederherstellen

Auf einem neuen Server oder nach `docker compose down --volumes` auf dem alten, was alles löscht, was dort noch ist:

1. Kopiere einen Tag der Sicherung in einen leeren Ordner und wechsle hinein. Darin müssen `.env` und `compose.yaml` liegen.

2. Stelle Datenbank und Dateien wieder her und starte Nacho:

   ```sh
   docker compose up --detach --wait postgres
   docker compose exec -T postgres pg_restore --username postgres --dbname nacho --exit-on-error < nacho.dump
   docker compose run --rm --no-deps -T --entrypoint tar object-store -xf - -C /data < files.tar
   docker compose up --detach --wait
   ```

3. Richte die nächtliche Sicherung wieder ein, wie in Schritt 2 unter [Sichern](#sichern).

Alles ist wie zum Zeitpunkt der Sicherung. Die Leute bleiben angemeldet.

## Kubernetes

Der Chart sichert in einen S3-Speicher: die Datenbank laufend, sodass höchstens ein paar Minuten verloren gehen, und die Dateien jede Stunde. Einmal in der Woche stellt er die Datenbank in einer Kopie wieder her und prüft sie. Alles bleibt 30 Tage erhalten (`backup.retentionDays`). Hat ein Space mehr als 200.000 Dateien, gib der stündlichen Sicherung in `backup.jobResources` mehr Arbeitsspeicher.

### Die Sicherung einrichten

1. Lege bei einem S3-Dienst außerhalb des Clusters zwei Buckets an, `nacho-db` und `nacho-files`, und einen Schlüssel, der beide lesen und schreiben darf. Gib ihn nur Nacho.

2. Installiere das Plugin für Sicherungen von CloudNativePG. Es braucht den cert-manager.

   ```sh
   helm install barman-cloud plugin-barman-cloud --repo https://cloudnative-pg.github.io/charts --version 0.9.0 \
     --namespace cnpg-system --wait
   ```

3. Lege das Secret mit dem Schlüssel an:

   ```sh
   kubectl create secret generic nacho-backup-store --namespace nacho \
     --from-literal=accessKey='…' --from-literal=secretKey='…'
   ```

4. Ergänze `values.yaml` und führe [`helm upgrade`](./kubernetes.md#festlegen-wer-sich-registrieren-darf) aus. Mit einer einzelnen Instanz von PostgreSQL steht Nacho dabei bis zu fünf Minuten still, weil die Datenbank neu startet.

   ```yaml
   backup:
     enabled: true
     store:
       enabled: false
       external:
         endpoint: https://s3.example.com
         region: eu-central-1
   ```

5. Warte nicht auf die erste Nacht, sondern mach eine vollständige Sicherung. Speichere das als `full-backup.yaml`:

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

   Diese Befehle machen bei jedem Aufruf eine neue vollständige Sicherung:

   ```sh
   kubectl config set-context --current --namespace nacho
   backup=$(kubectl create -f full-backup.yaml --output name)
   kubectl wait "$backup" --for=jsonpath='{.status.phase}'=completed --timeout=10m
   ```

6. Sichere auch die Dateien und lass den Chart prüfen, ob sich alles wiederherstellen lässt. Das dauert etwa zehn Minuten:

   ```sh
   kubectl create job nacho-files-first --from=cronjob/nacho-backup-files
   kubectl create job nacho-check-first --from=cronjob/nacho-restore-check
   kubectl wait job/nacho-files-first job/nacho-check-first --for=condition=complete --timeout=1h
   ```

Auch die Befehle auf dem Rest dieser Seite setzen voraus, dass `nacho` der aktuelle Namespace ist.

### Die Secrets aufbewahren

Die Passwörter und Schlüssel gibt es nur im Cluster. Sichere sie, und wiederhole das, wenn du eine neue Funktion einschaltest:

```sh
kubectl get secrets --selector app.kubernetes.io/component=generated-secret --output json \
  | jq 'del(.items[].metadata | .uid, .resourceVersion, .creationTimestamp, .managedFields)' > nacho-secrets.json
```

Leg die Datei in einen Passwortmanager oder an einen anderen sicheren Ort, zusammen mit `values.yaml` und den Secrets, die du selbst angelegt hast. Ohne den Schlüssel in `nacho-app` sind nach einer Wiederherstellung alle abgemeldet, und Einmalcodes und die Geheimnisse von Integrationen sind verloren.

### Die Datenbank wiederherstellen

Nach einem Fehler oder einem verlorenen Volume. Mit den Dateien musst du nichts tun, wenn der Zeitpunkt in den letzten 30 Tagen liegt, denn so lange behält Nacho gelöschte Dateien. Liegt er weiter zurück, kopiere auch jeden Ordner `nacho-files/deleted/<Tag>` seitdem zurück, wie in Schritt 2 unter [Die Dateien wiederherstellen](#die-dateien-wiederherstellen). Mit ArgoCD schalte zuerst die automatische Synchronisierung ab.

1. Halte Nacho an und vergewissere dich, dass die Sicherung bis zu dem Zeitpunkt reicht, den du zurückhaben willst:

   ```sh
   kubectl scale deployment nacho-api nacho-realtime nacho-worker --replicas=0
   kubectl get backups
   kubectl exec service/nacho-postgres-rw -c postgres -- psql nacho --command 'select pg_switch_wal()'
   kubectl exec service/nacho-postgres-rw -c postgres -- psql nacho \
     --command "select count(*) from pg_ls_archive_statusdir() where name like '%.ready'"
   ```

   Eine Sicherung von vor diesem Zeitpunkt, aber seit der letzten Wiederherstellung, muss `completed` zeigen. Der letzte Befehl zählt, was die Datenbank noch nicht an die Sicherung übergeben hat, und muss `0` zeigen; sonst warte eine Minute und wiederhole ihn. Solange eines von beiden fehlt, mach nicht weiter: Der nächste Schritt löscht die einzige Kopie.

   Ist die Datenbank schon verloren, antwortet der letzte Befehl nicht. Stelle dann den letzten Stand wieder her.

2. Lösche die Datenbank. Die Sicherung bleibt.

   ```sh
   kubectl delete cluster nacho-postgres
   ```

3. Sag in `values.yaml`, wo die Sicherung liegt und welchen Zeitpunkt du zurückhaben willst. Die neue Datenbank schreibt ihre Sicherung unter einem neuen Namen.

   ```yaml
   postgres:
     recovery:
       enabled: true
       serverName: nacho-postgres      # der bisherige Name
       targetTime: "2026-12-06 09:55:00+01:00"
   backup:
     serverName: nacho-postgres-2      # ein neuer Name
   ```

   Ohne `targetTime` bekommst du den letzten Stand.

4. Führe [`helm upgrade`](./kubernetes.md#festlegen-wer-sich-registrieren-darf) aus. Nach ein bis zwei Minuten zeigt `kubectl get cluster nacho-postgres` eine gesunde Datenbank, und die Pods starten. Eine Rolle mit Autoscaling musst du von Hand starten: `kubectl scale deployment nacho-worker --replicas=1`, die anderen ebenso.

5. Mach sofort eine vollständige Sicherung wie in Schritt 5 der [Einrichtung](#die-sicherung-einrichten).

Lass die Werte unter `recovery` stehen; sie zählen nur, wenn die Datenbank angelegt wird. Bei der nächsten Wiederherstellung ist `recovery.serverName` dann `nacho-postgres-2`, und `backup.serverName` bekommt einen dritten Namen.

Accounts, die nach dem gewählten Zeitpunkt gelöscht wurden, werden von selbst wieder gelöscht. Tokens von Bots, die danach widerrufen wurden, gelten wieder: Widerrufe sie noch einmal.

### Die Dateien wiederherstellen

Wenn der Speicher für Dateien verloren ist:

1. Halte die stündliche Sicherung an, damit sie den leeren Speicher nicht für den neuen Stand hält. Warte, bis `kubectl get cronjob nacho-backup-files` unter `ACTIVE` eine `0` zeigt.

   ```sh
   kubectl patch cronjob nacho-backup-files --patch '{"spec": {"suspend": true}}'
   ```

2. Kopiere alles zurück:

   ```sh
   kubectl create job nacho-restore-files --from=cronjob/nacho-backup-files --dry-run=client --output yaml \
     | kubectl patch --local --filename - --type json --output yaml --patch '[{"op": "replace",
         "path": "/spec/template/spec/containers/0/command",
         "value": ["rclone", "copy", "backup:nacho-files/current", "files:nacho", "--ignore-existing"]}]' \
     | kubectl create --filename -
   kubectl wait job/nacho-restore-files --for=condition=complete --timeout=6h
   ```

3. Ist schon eine Sicherung mit dem leeren Speicher gelaufen, liegen die Dateien in `nacho-files/deleted/<Tag>`. Wiederhole dann Schritt 2 mit `backup:nacho-files/deleted/<Tag>` und einem anderen Namen für den Job.

4. Erst wenn `kubectl wait` für jede Kopie `condition met` gemeldet hat, schalte die Sicherung wieder ein. Sonst hielte sie für gelöscht, was noch fehlt. Ist ein Job gescheitert, nennt `kubectl logs job/nacho-restore-files` den Grund.

   ```sh
   kubectl patch cronjob nacho-backup-files --patch '{"spec": {"suspend": false}}'
   ```

### Einen verlorenen Cluster wiederherstellen

1. [Bereite den neuen Cluster vor](./kubernetes.md#den-cluster-vorbereiten), mit dem Plugin für Sicherungen, und lege den Namespace an.
2. Lege die Secrets an: `kubectl apply -f nacho-secrets.json`, danach `nacho-smtp`, `nacho-backup-store` und alle anderen, die du selbst angelegt hattest.
3. Ergänze `values.yaml` wie oben um `postgres.recovery` und einen neuen `backup.serverName`, ohne `targetTime`.
4. Führe `helm install` aus wie bei der ersten Installation und stelle sofort die Dateien wieder her.
5. Mach eine vollständige Sicherung wie in Schritt 5 der [Einrichtung](#die-sicherung-einrichten).

### Ein Sicherungsspeicher im Cluster

Ohne `backup.store.enabled: false`, wie im [Produktionsprofil](./production.md#das-produktionsprofil), betreibt der Chart einen eigenen Speicher für Sicherungen im Cluster und braucht keine Buckets. Er übersteht den Verlust des Clusters nicht. Ergänze eine verschlüsselte Kopie an einem anderen Ort:

```yaml
backup:
  offsite:
    enabled: true
    endpoint: https://s3.example.com
    region: eu-central-1
    bucket: nacho-backup
```

- Das Secret `nacho-backup-offsite` enthält `accessKey` und `secretKey` des Ziels und `cryptPassword` und `cryptSalt`, zwei lange zufällige Zeichenfolgen. Ohne diese beiden kann niemand die Kopie lesen: Bewahre sie außerhalb des Clusters auf und ändere sie nie.
- Schalte für den Bucket Versionierung ein und lass alte Versionen nach 30 Tagen löschen. Der Schlüssel darf keine Versionen löschen dürfen. Dann übersteht die Kopie auch, dass jemand den Cluster übernimmt.
- Um einen verlorenen Cluster wiederherzustellen, entschlüssele die Kopie zuerst mit [rclone](https://rclone.org/crypt/) in einen anderen S3-Speicher, mit einem Remote vom Typ `crypt` und beiden Zeichenfolgen über dem Bucket. Mach dann wie oben weiter, mit diesem Speicher als `backup.store.external`.

#### Die Kopie wird verweigert

Steht im Log von `nacho-backup-offsite` das Wort `REFUSED`, hat der Sicherungsspeicher im Cluster vieles verloren, was die Kopie noch enthält. Der Job löscht dann nichts in der Kopie. Finde zuerst heraus, warum.

- Hast du die Daten absichtlich gelöscht, zum Beispiel mit einem kleineren `backup.retentionDays`, lass einen Lauf durch:

  ```sh
  kubectl create job nacho-offsite-once --from=cronjob/nacho-backup-offsite --dry-run=client --output yaml \
    | kubectl set env --local --filename - MAX_DELETE_PERCENT=100 --output yaml | kubectl create --filename -
  ```

- Ist der Speicher leer zurückgekommen, mach bald eine vollständige Sicherung: Bis dahin reicht nur die Kopie zurück. Halte den Job an (`kubectl patch cronjob nacho-backup-offsite --patch '{"spec": {"suspend": true}}'`), kopiere beide Ordner mit rclone zurück und lass ihn erst dann wieder laufen.

## Verwandte Seiten

- [Aktualisieren und warten](./maintenance.md)
- [Produktion auf Kubernetes](./production.md)
