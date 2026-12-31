---
title: Aktualisieren und warten
description: Nacho aktualisieren, Leuten helfen, die sich nicht anmelden können, die Ursache eines Problems finden und Nacho deinstallieren, mit Docker Compose oder Kubernetes.
---

## Aktualisieren

Lies die [Release Notes](https://github.com/u-nik/nacho-chat/releases) (auf Englisch) jeder Version zwischen deiner und der neuen: Sie sagen, wenn eine Version etwas von dir braucht. Vergewissere dich, dass die letzte [Sicherung](./backup.md) geklappt hat.

### Docker Compose

```sh
curl -fLO https://github.com/u-nik/nacho-chat/releases/latest/download/compose.yaml
docker compose pull
docker compose up --detach --wait --force-recreate
```

Nacho steht etwa eine Minute still. Die Leute bleiben angemeldet, und ihre Fenster verbinden sich von selbst wieder.

### Kubernetes

```sh
helm upgrade nacho oci://ghcr.io/u-nik/nacho-chat/nacho --namespace nacho --values values.yaml
kubectl rollout status deployment/nacho-api --namespace nacho
```

Die Pods wechseln nacheinander, und der erste neue bringt die Datenbank auf den neuen Stand. Eine Aktualisierung des Medienservers beendet laufende Anrufe.

Mit dem [Produktionsprofil](./production.md#das-produktionsprofil) lösche den Ordner `nacho`, hol den neuen Chart und aktualisiere mit dem Befehl von dort: Jede Version bringt ihr eigenes Profil mit.

### Zurück zur Version davor

Nur die Version direkt vor der aktuellen passt zur geänderten Datenbank. Nichts, was jemand geschrieben hat, geht verloren.

- Docker Compose: Hol `compose.yaml` von `https://github.com/u-nik/nacho-chat/releases/download/v<Version>/compose.yaml` und starte sie wie bei einer Aktualisierung.
- Kubernetes: `helm history nacho --namespace nacho` zeigt die Revisionen, `helm rollback nacho <Revision> --namespace nacho` geht zurück.

Nach einer Wiederherstellung der Datenbank nimm nicht `helm rollback`, denn das nähme auch den Namen der Sicherung zurück. Führe stattdessen `helm upgrade` mit der älteren `--version` aus; mit dem Produktionsprofil hol zuerst den älteren Chart mit `helm pull … --version`.

### Die Signatur prüfen

Images und Chart sind mit [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) signiert. So prüfst du eine Version, bevor du sie installierst:

```sh
version=1.0.0
for artifact in server nacho; do
  cosign verify "ghcr.io/u-nik/nacho-chat/$artifact:$version" \
    --certificate-identity "https://github.com/u-nik/nacho-chat/.github/workflows/release.yml@refs/tags/v$version" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com
done
```

## Accounts

Diese Befehle helfen Leuten, die sich selbst nicht helfen können. Mit Docker Compose beginnen sie so:

```sh
docker compose exec api /app/nacho account create anna@example.com
```

Mit Kubernetes so:

```sh
kubectl exec deploy/nacho-api -c api --namespace nacho -- /app/nacho account create anna@example.com
```

| Befehl | Was er tut |
| --- | --- |
| `account create <Adresse>` | Legt einen Account an und schickt einen Link, um das Passwort festzulegen. Der Link gilt 30 Minuten; danach fordert die Person auf der Anmeldeseite einen neuen an. |
| `account remove-second-factor <Adresse>` | Entfernt Einmalcodes, Passkeys und Wiederherstellungscodes, wenn jemand alle verloren hat. Vergewissere dich zuerst, dass wirklich diese Person fragt. |
| `account end-sessions <Adresse>` | Meldet den Account überall ab und trennt seine Anwendungen, wenn ein Gerät verloren oder gestohlen ist. |

Probieren andere immer wieder Passwörter für einen Account aus, ist er bis zu 15 Minuten gesperrt. Die Person kann sich weiter mit einem Browser anmelden, den sie schon benutzt hat, oder ein neues Passwort festlegen.

## Wenn etwas nicht funktioniert

Sieh zuerst nach, was nicht läuft, und dann in sein Log:

| | Docker Compose | Kubernetes |
| --- | --- | --- |
| Überblick | `docker compose ps --all` | `kubectl get pods --namespace nacho` |
| Log | `docker compose logs api` | `kubectl logs deploy/nacho-api --namespace nacho` |

`api` antwortet den Browsern, `realtime` stellt neue Nachrichten sofort zu, und `worker` verschickt E-Mails, prüft Dateien und erledigt alles andere im Hintergrund.

| Was du siehst | Was du tun kannst |
| --- | --- |
| Nach einer Aktualisierung startet die neue Version nicht | Das Log des Schritts `migrate` nennt den Grund: `docker compose logs migrate` oder `kubectl logs <Pod> -c migrate`. Bei `lock timeout` warte: Kubernetes versucht es von selbst noch einmal, mit Docker Compose starte die Aktualisierung neu. Geh sonst zurück zur Version davor. |
| Neue Nachrichten erscheinen erst nach dem Neuladen | `realtime` oder NATS läuft nicht, oder ein Proxy vor Nacho lässt keine WebSockets durch. |
| Große Dateien brechen beim Hochladen ab | Ein Proxy vor Nacho begrenzt Größe oder Zeit. Erlaube 1 GB und 15 Minuten. |
| Uploads schlagen ganz fehl | Der Speicher für Dateien ist voll oder läuft nicht. |
| Die Suche findet keine Wortteile, obwohl OpenSearch eingeschaltet ist | OpenSearch läuft nicht, oder `worker` baut seinen Index noch. Die Logs von `worker` und OpenSearch nennen den Grund. |
| Niemand kann sich anmelden, obwohl das Passwort stimmt | Mit Kubernetes ist `api.trustedProxies` [zu niedrig](./production.md#nacho-sagen-wie-viele-proxys-davor-stehen). |
| Eine Fehlermeldung zeigt eine ID | Suche diese ID im Log von `api`. |

### Ein Space ist voll

Ein Space fasst 5 GB an Dateien, zusammen mit den gelöschten bis zu 10 GB. Braucht ein Space mehr, erhöhe sein Limit in der Datenbank, hier auf 10 GB für den Space mit der Adresse `acme`:

```sh
docker compose exec postgres psql --username postgres nacho \
  --command "update spaces set file_quota = 10 * 1024^3 where slug = 'acme'"
```

Mit Kubernetes beginnt der Befehl mit `kubectl exec service/nacho-postgres-rw -c postgres --namespace nacho -- psql nacho`. Das Limit gilt ab dem nächsten Upload. Achte darauf, dass das Volume der Dateien Platz für das Doppelte hat.

### Ein Volume ist voll

Lösche nie Dateien in den Volumes von Hand, weder die der Datenbank noch die des Speichers. Vergrößere das Volume:

- Docker Compose: mehr Platz auf der Festplatte des Servers. `docker system df` zeigt, was Docker belegt, `docker image prune --all` entfernt alle Images, die kein Container benutzt, zum Beispiel die früherer Versionen.
- Kubernetes, Datenbank: Erhöhe `postgres.storage.size` und führe `helm upgrade` aus. Steht die Datenbank schon, vergrößere auch ihr Volume, bei mehreren Instanzen jedes: `kubectl patch pvc nacho-postgres-1 --namespace nacho --patch '{"spec": {"resources": {"requests": {"storage": "40Gi"}}}}'`.
- Kubernetes, Dateien und Sicherung: Vergrößere die Volumes `data-nacho-object-store-0` und `data-nacho-backup-store-0` genauso. Lass die Größe in `values.yaml`, wie sie ist, denn Kubernetes verweigert die Änderung.
- Kubernetes, OpenSearch: Erhöhe `opensearch.storage.size`, lösche das alte Volume mit `kubectl delete statefulset nacho-opensearch --namespace nacho` und führe `helm upgrade` aus. Nacho baut den Index aus der Datenbank neu und findet bis dahin keine Wortteile.

Für Datenbank, Dateien und Sicherung muss die StorageClass das erlauben (`kubectl get storageclass`, Spalte `ALLOWVOLUMEEXPANSION`).

### Eine neue Hauptversion von PostgreSQL

Die Release Notes sagen, wenn eine Version eine mitbringt.

Mit Docker Compose kann das neue PostgreSQL die alten Daten nicht lesen. Halte Nacho mit `docker compose stop api realtime worker` an, mach eine [Sicherung](./backup.md#docker-compose) und stelle sie mit der `compose.yaml` der neuen Version statt der gesicherten wieder her.

Mit Kubernetes wird die Datenbank während der Aktualisierung umgewandelt, und zurück geht es nur mit einer Wiederherstellung:

1. Halte Nacho an: `kubectl scale deployment nacho-api nacho-realtime nacho-worker --replicas=0 --namespace nacho`
2. Mach eine vollständige Sicherung wie in Schritt 5 der [Einrichtung](./backup.md#die-sicherung-einrichten).
3. Gib `backup.serverName` in `values.yaml` einen neuen Namen und aktualisiere.
4. Mach noch eine vollständige Sicherung.

Um den Tag selbst zu wählen, trage bis dahin das bisherige Image in `image.postgres` ein.

## Deinstallieren

### Docker Compose

`docker compose down` hält Nacho an und behält alle Daten. `docker compose down --volumes` löscht auch die Datenbank, die Dateien und die Zertifikate und lässt sich nicht rückgängig machen.

### Kubernetes

```sh
helm uninstall nacho --namespace nacho
```

Die Daten bleiben: die Datenbank, die weiterläuft, die Volumes der Dateien und der Sicherung und die erzeugten Secrets. Nur das Volume von OpenSearch geht, denn seinen Inhalt kann Nacho neu machen. Installierst du den Chart mit demselben Namen, im selben Namespace und mit denselben Werten noch einmal, ist alles wieder da. Unter einem anderen Namen setze `fullnameOverride: nacho` und übergib dem neuen Namen zuerst, was geblieben ist:

```sh
for kept in cluster/nacho-postgres objectstore/nacho-backup secret/nacho-backup-region; do   # die letzten zwei: mit Sicherung
  kubectl annotate "$kept" --namespace nacho --overwrite meta.helm.sh/release-name=<neuer Name>
done
```

Geht die Sicherung in den Speicher des Charts, wie im Produktionsprofil, dann fehlt dieser Speicher solange, und das Volume der Datenbank läuft voll. Halte die Datenbank an, wenn es länger als ein paar Tage dauert. Starte sie mit `off` statt `on` wieder, direkt bevor du den Chart erneut installierst:

```sh
kubectl annotate cluster nacho-postgres --namespace nacho --overwrite cnpg.io/hibernation=on
```

Um alles zu löschen, was sich nicht rückgängig machen lässt, lösche die Datenbank und danach den Namespace, wenn sonst nichts darin läuft:

```sh
kubectl delete cluster nacho-postgres --namespace nacho
kubectl delete namespace nacho
```

Buckets außerhalb des Clusters bleiben; lösche sie bei ihrem Anbieter.

## Verwandte Seiten

- [Sichern und wiederherstellen](./backup.md)
- [Einstellungen](./settings.md)
- [Fehlerbehebung](../reference/troubleshooting.md) für die Leute, die Nacho benutzen
