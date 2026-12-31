---
title: Mit Docker Compose installieren
description: Nacho Schritt für Schritt auf einem einzelnen Linux-Server mit Docker Compose installieren, mit HTTPS.
---

Mit Docker Compose läuft Nacho auf einem Server: die Anwendung, ihre Datenbank, der Speicher für Dateien und ein Webserver, der sich die Zertifikate für HTTPS selbst holt.

## Bevor du anfängst

- Ein Linux-Server mit der [Docker Engine](https://docs.docker.com/engine/install/) ab Version 27 und ihrem Compose-Plugin. Docker ohne Root-Rechte („rootless“) passt nicht: Nacho sähe dann für alle dieselbe Adresse.
- Zwei Hostnamen, die auf diesen Server zeigen, hier `chat.example.com` und `files.chat.example.com`.
- Die Ports 80 und 443, frei auf dem Server und für die Zertifikate aus dem Internet erreichbar.
- Adresse und Zugangsdaten eines SMTP-Servers.

## Installieren

1. Lege einen Ordner an und hol die zwei Dateien der neuesten Version:

   ```sh
   mkdir nacho && cd nacho
   curl -fLO https://github.com/u-nik/nacho-chat/releases/latest/download/compose.yaml
   curl -fL -o .env https://github.com/u-nik/nacho-chat/releases/latest/download/env.example
   ```

2. Öffne `.env` und trage deine Hostnamen und deinen SMTP-Server ein.

3. Erzeuge die Passwörter und Schlüssel. Mach das nur einmal: Die Datenbank behält die ersten Passwörter.

   ```sh
   for name in POSTGRES_PASSWORD NACHO_MIGRATE_DB_PASSWORD NACHO_DB_PASSWORD \
     NACHO_NATS_PASSWORD NACHO_S3_SECRET_KEY NACHO_CAPTCHA_KEY; do
     echo "$name=$(openssl rand -hex 20)"
   done >> .env
   echo "NACHO_SECRET_KEYS=$(openssl rand -base64 32)" >> .env
   echo "NACHO_PUSH_VAPID_PRIVATE_KEY=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')" >> .env
   chmod 600 .env
   ```

4. Starte Nacho:

   ```sh
   docker compose up --detach --wait
   ```

   Der Befehl endet, sobald alles läuft. Die Zertifikate folgen innerhalb einer Minute.

5. Öffne `https://chat.example.com`, [erstelle deinen Account](../start/account.md) und deinen ersten [Space](../start/spaces.md). Schreib eine Nachricht und lade eine Datei hoch: Dann weißt du, dass E-Mails, beide Hostnamen und der Speicher funktionieren.

Bewahre eine Kopie von `.env` an einem sicheren Ort auf, zum Beispiel in einem Passwortmanager. Ohne sie lässt sich eine Sicherung nicht vollständig wiederherstellen.

## Festlegen, wer sich registrieren darf

Am Anfang kann jeder, der die Adresse öffnen kann, einen Account erstellen. Um das einzuschränken, lege neben `compose.yaml` eine Datei `nacho.env` an, zum Beispiel:

```sh
NACHO_REGISTRATION=domains
NACHO_REGISTRATION_DOMAINS=example.com
```

Führe danach noch einmal `docker compose up --detach --wait` aus. Was sonst noch in diese Datei gehört, steht unter [Einstellungen](./settings.md).

## Den Aufbau ändern

Lass `compose.yaml`, wie sie ist, denn eine Aktualisierung ersetzt sie. Änderungen an den Diensten gehören in eine Datei `compose.override.yaml`, die Docker Compose zusätzlich liest. So läuft Nacho zum Beispiel hinter einem Webserver, der die Ports 80 und 443 schon benutzt:

```yaml
services:
  caddy: !reset null
  api:
    ports: ["127.0.0.1:8080:8080"]
  realtime:
    ports: ["127.0.0.1:8081:8080"]
  object-store:
    ports: ["127.0.0.1:9000:9000"]
```

Dein Webserver

- leitet dann `/ws` unter dem ersten Hostnamen als WebSocket an Port 8081 weiter und alles andere an Port 8080,
- leitet `/nacho/` unter dem zweiten Hostnamen an Port 9000 weiter und ergänzt den Header `X-Content-Type-Options: nosniff`,
- gibt den ursprünglichen Header `Host` weiter, hängt die Adresse des Browsers an `X-Forwarded-For` an und nimmt Uploads von 1 GB an.

## Wenn etwas nicht funktioniert

| Was du siehst | Was du tun kannst |
| --- | --- |
| `docker compose up` nennt eine fehlende Variable | Ein Wert in `.env` ist leer. Vergleiche die Datei mit `env.example`. |
| Ein Dienst wird nicht „healthy“ | `docker compose ps` zeigt, welcher, und `docker compose logs api`, warum. |
| Der Browser warnt vor dem Zertifikat | `docker compose logs caddy`. Meist zeigt ein Hostname noch nicht auf den Server, oder Port 80 ist zu. |
| Es kommt keine E-Mail an | `docker compose logs worker` zeigt, was der SMTP-Server antwortet. |
| Eine Datei lässt sich nicht hochladen | Der zweite Hostname zeigt nicht auf den Server, oder eine Firewall sperrt ihn. |

## Verwandte Seiten

- [Sichern und wiederherstellen](./backup.md): Richte das ein, bevor sich Leute auf Nacho verlassen.
- [Aktualisieren und warten](./maintenance.md)
- [Einstellungen](./settings.md)
