---
title: Administration
description: Wie die Administratoren einer Installation Spaces und Accounts finden, einen Space sperren oder löschen und wo jeder Schritt festgehalten wird.
---

In der Administration siehst du, welche Spaces es in deiner Installation gibt, und handelst, wenn jemand Missbrauch meldet oder Hilfe braucht. Sie ist nur für die Administratoren der Installation da.

Du siehst Zahlen, nie Inhalte: keine Nachrichten, keine Dateien und keine Namen außer denen der Owner eines Space. Als Administrator kommst du in keinen Space hinein, und du kannst weder Rollen ändern noch im Namen anderer handeln.

![Die Administration mit der Suche nach einem Account und der Liste der Spaces](../../../../assets/screenshots/de/installation/administration.webp)

## Administrator werden

1. Trage die Adresse deines Accounts in den [Einstellungen der Installation](./settings.md#accounts-und-spaces) ein, als `platformAdmins` oder `NACHO_PLATFORM_ADMINS`.
2. Lass die Änderung wirksam werden, wie dort beschrieben, und lade Nacho neu.
3. Wähle **Administration** im Account-Menü unten links.

Ohne den Eintrag in den Einstellungen verliert der Account die Administration wieder.

## Einen Space finden

Gib unter **Spaces suchen** einen Teil des Namens oder der Adresse ein. Die Liste zeigt zu jedem Space, ob er in Benutzung ist, seine Mitglieder und Gäste, den belegten Speicher und wann er angelegt und die letzte Nachricht geschrieben wurde.

Öffne einen Space, um seine **Owner** mit ihren E-Mail-Adressen zu sehen.

## Einen Space sperren

1. Öffne den Space und wähle **Space sperren …**.
2. Gib den **Grund** ein. Die Owner lesen ihn.
3. Wähle **Space sperren**.

Von da an gilt:

- Niemand kann den Space nutzen, und dort wird nichts gesendet, empfangen oder gemeldet. Auch Bots, Webhooks und Workflows stehen still.
- Mitglieder sehen, dass der Space gesperrt ist, aber nicht, warum.
- Owner sehen den Grund und können den Space exportieren oder löschen.
- Nachrichten und Dateien bleiben. Hat der Space eine [Frist für seine Nachrichten](../space/retention.md), läuft sie weiter. Ein laufender [Import](../space/import.md) endet und muss neu gestartet werden.

Niemand bekommt deswegen eine E-Mail. Willst du es den Ownern sagen, schreib an die Adressen auf der Seite des Space.

**Sperre aufheben …** öffnet den Space wieder für alle Mitglieder. Was in der Zwischenzeit fällig war, wird nicht nachgeholt: Geplante Nachrichten etwa erscheinen bei denen, die sie geschrieben haben, als nicht gesendet.

## Einen Space löschen

1. Öffne den Space und wähle **Space löschen …**.
2. Gib zur Bestätigung die Adresse des Space ein.
3. Wähle **Space löschen**.

Das ist dasselbe, wie wenn ein Owner den [Space löscht](../space/export-and-deletion.md#einen-space-löschen): Alle Mitglieder verlieren den Zugang, alle Owner erfahren es per E-Mail, und jeder Owner kann ihn 30 Tage lang wiederherstellen. Soll ihn in dieser Zeit niemand mehr nutzen, sperre ihn zusätzlich: Dann bleibt er zu, auch wenn ein Owner ihn wiederherstellt.

## Einen Account suchen

Gib unter **E-Mail-Adresse** die ganze Adresse ein und wähle **Account suchen**. Du siehst, ob es einen Account gibt, wann er sich zuletzt angemeldet hat und in wie vielen Spaces er ist, aber nicht, in welchen.

Nacho führt keine Liste der Anmeldungen. Hat sich lange niemand mit dem Account angemeldet, steht dort **Nicht bekannt**.

Kann sich jemand nicht anmelden, helfen die [Befehle für Accounts](./maintenance.md#accounts).

## Sehen, wer was getan hat

Nacho hält jeden Space fest, der hier geöffnet, gesperrt, wieder freigegeben oder gelöscht wird, und jeden Account, nach dem gesucht wird, zusammen mit dem Administrator, der es getan hat. Die Einträge bleiben 400 Tage. Sie enthalten Kennungen, keine Namen oder Adressen, und den Grund einer Sperre.

Das Protokoll steht nur in der Datenbank. Mit Docker Compose:

```sh
docker compose exec postgres psql --username postgres nacho \
  --command "select created_at, actor_id, action, target_id, data from platform_audit_events order by created_at desc limit 50"
```

Mit Kubernetes beginnt der Befehl mit `kubectl exec service/nacho-postgres-rw -c postgres --namespace nacho -- psql nacho`. Wessen Account zu einer Kennung gehört, steht in der Tabelle `accounts`, welcher Space, in der Tabelle `spaces`.

Die Owner eines Space sehen in seinem [Audit-Protokoll](../space/audit-log.md), dass er gesperrt, wieder freigegeben oder gelöscht wurde. Statt deines Namens steht dort „Der Betreiber dieser Installation“.

## Verwandte Seiten

- [Einstellungen](./settings.md)
- [Aktualisieren und warten](./maintenance.md)
- [Einen Space exportieren und löschen](../space/export-and-deletion.md)
