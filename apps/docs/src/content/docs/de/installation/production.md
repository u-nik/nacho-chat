---
title: Produktion auf Kubernetes
description: Nacho mit dem Produktionsprofil des Helm-Charts auf mehreren Servern betreiben, die Größe planen und vorhandene Datenbanken und Speicher benutzen.
---

Die [einfache Installation](./kubernetes.md) hat einen Pod je Komponente. Diese Seite ist für Installationen, die den Ausfall eines Servers überstehen müssen oder Datenspeicher benutzen, die du schon betreibst.

## Das Produktionsprofil

Der Chart bringt eine Datei `values-production.yaml` mit, die einschaltet, was der Produktivbetrieb braucht:

- zwei Pods je Rolle, zwei Instanzen von PostgreSQL und drei Nodes von NATS
- eine [Sicherung](./backup.md#kubernetes) der Datenbank und der Dateien
- die Prüfung hochgeladener Dateien auf Viren mit ClamAV
- eine Grenze je IP-Adresse vor der Anmeldung, mit Traefik
- NetworkPolicies, die die Pods von Nacho gegen den Rest des Clusters abschließen

Der Cluster braucht mindestens vier Nodes, eine StorageClass mit replizierten Volumes, ein Netzwerk-Plugin, das NetworkPolicies durchsetzt, Traefik, cert-manager und CloudNativePG mit seinem [Plugin für Sicherungen](./backup.md#die-sicherung-einrichten).

1. Hol den Chart, denn Helm braucht das Profil als Datei:

   ```sh
   helm pull oci://ghcr.io/u-nik/nacho-chat/nacho --untar
   ```

2. Prüfe, in welchen Namespaces dein Cluster betreibt, was das Profil erwartet: Traefik in `traefik`, Prometheus in `monitoring` und CloudNativePG in `cnpg-system`. Stimmt ein Name nicht, sind die Pods nicht erreichbar. Nenne einen anderen in `values.yaml`, `monitoring` und `postgresOperator` auf dieselbe Weise. Für das Traefik von k3s:

   ```yaml
   networkPolicies:
     ingressController:
       namespaceSelector:
         matchLabels: { kubernetes.io/metadata.name: kube-system }
   ```

3. Entscheide vor der ersten Installation, ob die Dateien auf mehrere Nodes verteilt werden (`objectStore.replicas: 4`). Aus einem Pod werden später keine vier, ohne die Dateien umzuziehen.

4. Installiere oder aktualisiere mit dem Profil zuerst und deinen eigenen Werten danach. Nimm diesen Befehl auch für jede spätere Änderung:

   ```sh
   helm upgrade --install nacho ./nacho --namespace nacho \
     --values nacho/values-production.yaml --values values.yaml
   ```

Das [Beispiel](https://github.com/u-nik/nacho-chat/blob/main/docs/values.example.yaml) zeigt die Werte einer großen Installation mit Autoscaling, Überwachung und External Secrets.

## Größen

| Komponente | Pods (Profil / einfach) | Angeforderter Speicher je Pod | Höchstens je Pod |
| --- | --- | --- | --- |
| `api` | 2 / 1 | 128 MB | 512 MB |
| `realtime` | 2 / 1 | 128 MB | 1 GB |
| `worker` | 2 / 1 | 384 MB | 768 MB |
| PostgreSQL | 2 / 1 | 512 MB | 2 GB |
| NATS | 3 / 1 | 400 MB | 832 MB |
| Dateien | 1 / 1 | 256 MB | 1 GB |
| ClamAV | 2 / keiner | 2,1 GB | 6 GB |
| Sicherung | 1 / keiner | 256 MB | 1 GB |
| OpenSearch, wenn du es [einschaltest](#opensearch) | 1 / 1 | 2 GB | 2 GB |

Zusammen fordert das Profil etwa 2 CPU-Kerne und 8 GB Arbeitsspeicher an, die einfache Installation etwa einen Kern und 2 GB. Ein Pod von `realtime` hält 5.000 Verbindungen, eine für jedes offene Fenster von Nacho.

Die Datenbank bekommt 20 GB je Instanz, die Dateien 20 GB und die Sicherung 100 GB. Ein Space braucht bis zum Doppelten seiner Grenze von 5 GB, weil gelöschte Dateien 30 Tage mitzählen. Ein Volume kann später nur wachsen, wenn seine StorageClass das erlaubt.

## Nacho sagen, wie viele Proxys davor stehen

Nacho bremst, wer immer wieder falsche Passwörter eingibt. Um nur die Adresse abzuweisen, von der sie kommen, muss es wissen, durch wie viele Proxys eine Anfrage geht:

| Vor Nacho steht | `api.trustedProxies` |
| --- | --- |
| Du bist nicht sicher, oder der Ingress-Controller sieht die Adresse eines Nodes statt der des Browsers | `0`, der Standard |
| Nur der Ingress-Controller, und er sieht die Adresse des Browsers (`externalTrafficPolicy: Local` oder das PROXY-Protokoll) | `1` |
| Davor noch ein Proxy oder CDN, dem der Ingress-Controller vertraut | `2`, mit dem Profil außerdem `signInRateLimit.ipDepth: 1` |

Mit `0` wird niemand abgewiesen; nach zu vielen falschen Passwörtern dauert jeder Versuch zwei Sekunden. Lass es im Zweifel dabei: Eine zu niedrige Zahl hält alle für eine Adresse, und dann kann jeder alle anderen aussperren.

Um die Zahl zu prüfen, lass ein Skript falsche Passwörter für eine Adresse ohne Account eingeben:

```sh
while sleep 0.2; do
  curl --silent --output /dev/null --write-out '%{http_code}\n' https://chat.example.com/auth/sign-ins \
    --header 'Origin: https://chat.example.com' --header 'X-Nacho-Csrf: 1' --header 'Content-Type: application/json' \
    --data '{"email":"niemand@example.com","password":"ein falsches Passwort"}'
done
```

Nach etwa 30 Antworten je Pod sind fast alle `429`; bleiben sie `401`, ist die Zahl `0` oder zu hoch. Während das Skript läuft, melde dich aus einem anderen Netz an, zum Beispiel mit einem Handy ohne WLAN. Wird das abgelehnt, ist die Zahl zu niedrig.

Die Adressen von [Webhooks](../integrations/webhooks.md) enthalten ihr Geheimnis. Wenn deine Proxys Zugriffe protokollieren, lass die Pfade unter `/hooks/` weg.

## OpenSearch

Mit OpenSearch findet die Suche auch [Wortteile](../messages/search.md#wortteile) und bleibt mit vielen Millionen Nachrichten schnell. Weder das Profil noch die einfache Installation schaltet es ein:

```yaml
opensearch:
  enabled: true
```

- Es enthält eine Kopie des Textes aller Nachrichten und sonst nichts, gemacht aus der Datenbank. Deshalb braucht es keine Sicherung, und nach einer Wiederherstellung macht Nacho die Kopie von selbst neu. Verschlüssele sein Volume wie das der Datenbank.
- Eine Million kurzer Nachrichten braucht etwa 0,3 GB, längere mehr. Lass noch einmal so viel Platz, denn OpenSearch braucht ihn ab und zu zum Aufräumen. Das Volume hat 20 GB (`opensearch.storage.size`).
- Es ist ein einzelner Pod. Solange er nicht läuft, sucht Nacho nach ganzen Wörtern weiter, und nichts geht verloren. Genauso ist es, während Nacho den Index neu baut, etwa nach manchen Aktualisierungen.
- Die Hälfte seines Speicherlimits bekommt OpenSearch selbst. Die 2 GB reichen für etwa zehn Millionen kurze Nachrichten. Bei mehr erhöhe `opensearch.resources`.

### Ein OpenSearch, das du schon betreibst

Version 2.15 oder neuer, mit einem Node oder mehreren. Elasticsearch funktioniert nicht.

```yaml
externalOpensearch:
  url: https://opensearch.example.com:9200
```

1. Lege eine Rolle an, die mit den Indizes von Nacho alles darf und sonst nichts:

   ```sh
   curl --user admin --request PUT https://opensearch.example.com:9200/_plugins/_security/api/roles/nacho \
     --header 'Content-Type: application/json' --data '{
       "cluster_permissions": ["indices:data/write/bulk"],
       "index_permissions": [{"index_patterns": ["nacho-messages*"], "allowed_actions": ["indices_all"]}]
     }'
   ```

2. Lege einen Benutzer mit dieser Rolle an und trage `username` und `password` in das Secret `nacho-opensearch` ein. Lass sonst niemanden diese Indizes lesen, denn sie enthalten den Text aller Nachrichten, auch der privaten.

3. Sorge dafür, dass OpenSearch nicht festhält, wonach gesucht wird:

   ```sh
   curl --user admin --request PUT https://opensearch.example.com:9200/_cluster/settings \
     --header 'Content-Type: application/json' --data '{"persistent": {
       "search.insights.top_queries.latency.enabled": false,
       "search.insights.top_queries.cpu.enabled": false,
       "search.insights.top_queries.memory.enabled": false
     }}'
   ```

   Eine ältere Version lehnt eine Einstellung, die sie nicht kennt, als „not recognized“ ab. Lass sie dann weg. Protokolliert OpenSearch langsame Suchen oder jeden Zugriff, nimm die Indizes von Nacho davon aus.

Teilen sich mehrere Installationen ein OpenSearch, gib jeder ein eigenes `externalOpensearch.indexPrefix` und der Rolle die Namen, die damit beginnen. Hat eine eigene Zertifizierungsstelle das Zertifikat von OpenSearch unterschrieben, trage sie in `extraCA` ein.

Schaltest du OpenSearch wieder aus oder änderst du das Präfix, lösche die bisherigen Indizes dort selbst: `nacho-messages*`, mit einem eigenen Präfix `<Präfix>-messages*`. Sie enthalten weiterhin den Text der Nachrichten.

## Eigene Datenspeicher

Jeden Datenspeicher des Charts kannst du durch einen Dienst ersetzen, den du schon betreibst. Dann sicherst du ihn auch selbst. Für OpenSearch steht das [weiter oben](#ein-opensearch-das-du-schon-betreibst).

### PostgreSQL

Version 17 oder 18 mit UTF-8 und ICU. Lege die Datenbank und zwei Rollen an:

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

Die Passwörter stehen in den Secrets `nacho-db-migrate` und `nacho-db-app`, jeweils mit `username` und `password`. `nacho_app` darf kein Superuser sein, Row-Level-Security nicht umgehen und nicht Mitglied von `nacho_migrate` sein.

Der Server muss genug Verbindungen erlauben, 134 für die einfache Installation und 215 für das Profil. Wenn du die Zahl der Pods oder `database.poolSize` änderst, rechne neu:

```text
(Pods von api + 1)      × (api.database.poolSize + 1)
+ (Pods von realtime + 1) × (realtime.database.poolSize + 1)
+ (Pods von worker + 1)   × (worker.database.poolSize + 2)
+ 20
```

PgBouncer funktioniert nur im Modus „session“ und muss `statement_timeout`, `lock_timeout` und `idle_in_transaction_session_timeout` durchlassen (`track_extra_parameters`, ab Version 1.26).

### Speicher für Dateien

Ein S3-Dienst, der Buckets über den Pfad anspricht und bedingtes Schreiben unterstützt, wie AWS S3.

```yaml
objectStore:
  enabled: false
  bucket: nacho
  region: eu-central-1
  external:
    endpoint: https://s3.example.com
```

- Lege den Bucket an und erlaube `https://chat.example.com` in seinen CORS-Regeln die Methode `PUT` mit den Headern `content-type` und `if-none-match`.
- Trage `accessKey` und `secretKey` in das Secret `nacho-object-store` ein. Gib diesen Schlüssel nur Nacho: Wer in den Bucket schreiben kann, kann den Web-Client verändern.
- Achte darauf, wie voll der Bucket ist. Passt nichts mehr hinein, schlagen Uploads fehl.

### NATS

Ein NATS-Server mit JetStream im Arbeitsspeicher.

```yaml
nats:
  enabled: false
externalNats:
  url: tls://nats.example.com:4222
  auth: password      # oder credentials, none
  replicas: 3         # die Zahl seiner Nodes
```

Das Secret `nacho-nats` enthält `username` und `password` oder `credentials` mit dem Inhalt einer Credentials-Datei. Lass nur Nacho diese Subjects benutzen, denn darüber läuft jede Nachricht:

- Senden und empfangen: `evt.>`, `acct.*`, `typ.>`, `pres.*`, `sess.*.ended`, `tok.*.ended`
- Senden: `$JS.API.INFO`, `$JS.API.STREAM.INFO.KV_presence`, `$JS.API.STREAM.CREATE.KV_presence`, `$JS.API.STREAM.UPDATE.KV_presence`, `$JS.API.DIRECT.GET.KV_presence.>`, `$KV.presence.>`
- Empfangen: `_INBOX.>`

## Secrets

Der Chart erzeugt vor jeder Installation und jedem Upgrade, was fehlt, und ändert nie ein vorhandenes Secret. Das sind alle, für den Fall, dass du sie selbst anlegst oder mit External Secrets aus einem Tresor holst (`externalSecrets.enabled`):

| Secret | Felder | Wird erzeugt |
| --- | --- | --- |
| `nacho-app` | `NACHO_SECRET_KEYS`: 32 zufällige Bytes in Base64 | Ja |
| `nacho-db-app`, `nacho-db-migrate` | `username` (`nacho_app`, `nacho_migrate`), `password` | Ja |
| `nacho-nats` | `username`, `password`, `routePassword`, nur Buchstaben und Ziffern | Ja |
| `nacho-object-store`, `nacho-backup-store` | `accessKey`, `secretKey` | Ja, für die Speicher des Charts |
| `nacho-opensearch` | `username`, nur Buchstaben, Ziffern und `.` `_` `-`, und `password` | Ja, für das OpenSearch des Charts |
| `nacho-push` | `vapidPrivateKey`: 32 zufällige Bytes in Base64url | Ja |
| `nacho-captcha` | `hmacKey` | Ja |
| `nacho-calls` | `apiKey`, `apiSecret` mit mindestens 32 Zeichen, nur Buchstaben und Ziffern | Ja, für den Medienserver des Charts |
| `nacho-smtp` | `username`, `password` | Nein |
| `nacho-identity-providers` | `googleClientSecret`, `microsoftClientSecret`, ein Feld je Anbieter | Nein |
| `nacho-backup-offsite` | `accessKey`, `secretKey`, `cryptPassword`, `cryptSalt` | Nein |

Lösche kein Secret, um es zu ändern: Ändere seinen Wert und starte die Pods neu. Bei `NACHO_SECRET_KEYS` kommt der neue Schlüssel mit einem Komma vor den alten, und der alte bleibt: Geheimnisse von Integrationen sind weiter mit ihm verschlüsselt. Mit mehreren Pods hänge ihn zuerst hinten an und stell ihn beim nächsten Neustart nach vorn.

Bei `nacho-nats` ersetze alle Pods von NATS auf einmal, denn mit verschiedenen Passwörtern lassen sich seine Nodes nicht zueinander. Bis alles wieder läuft, erscheinen neue Nachrichten nicht von selbst:

```sh
kubectl delete pod --namespace nacho --selector app.kubernetes.io/name=nats,app.kubernetes.io/instance=nacho
kubectl rollout restart deployment/nacho-api deployment/nacho-realtime deployment/nacho-worker --namespace nacho
```

## Überwachung

Mit dem Prometheus Operator und Grafana im Cluster bringen `observability.podMonitors`, `observability.alertRules` und `observability.dashboard` Metriken, Alarme und ein Dashboard. Jeder Alarm sagt in seiner Beschreibung, was er bedeutet (auf Englisch).

## Verwandte Seiten

- [Sichern und wiederherstellen](./backup.md)
- [Aktualisieren und warten](./maintenance.md)
- [Anrufe](./calls.md)
