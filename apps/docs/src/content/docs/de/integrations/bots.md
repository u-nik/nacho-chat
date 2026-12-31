---
title: Bots und die API
description: Einen Bot anlegen, ihm ein Token geben und damit die API von Nacho verwenden – Nachrichten lesen und senden, reagieren, Channels verwalten.
---

Ein Bot ist ein Mitglied ohne Account, als das ein Programm handelt. Mit einem Token kann das Programm über die API, was Menschen im Client tun: lesen, schreiben, reagieren, Dateien hochladen, Channels verwalten.

Soll dein Programm nur in einen Channel schreiben, ist ein [Webhook](./webhooks.md) einfacher.

## Einen Bot anlegen

Du brauchst das Recht, [Bots zu verwalten](./overview.md#wer-sie-einrichten-darf).

1. Öffne das Menü des Space und wähle **Integrationen**.
2. Wähle **Bot anlegen**, gib Name und Beschreibung ein und wähle **Anlegen**.
3. Füge den Bot den Channels hinzu, in denen er arbeiten soll: Menü des Channels → **Mitglieder** → **Hinzufügen**.

Ein Bot hat die Rolle Mitglied und sieht nur die Unterhaltungen, denen er angehört, auch seine Direktnachrichten. Wer Bots verwaltet, kann für jeden ein Token erzeugen und so lesen, was er liest. Für Channels, denen er nicht angehört, antwortet die API mit `404`, auch wenn sie öffentlich sind. Wo [nur bestimmte Personen schreiben dürfen](../channels/manage.md#nur-bestimmte-personen-schreiben-lassen), benenne ihn dort; sonst bekommt er `403 posting_restricted`.

## Ein Token erzeugen

1. Wähle beim Bot **Token erzeugen**.
2. Gib dem Token einen Namen, der sagt, wofür es ist.
3. Wähle die Berechtigungen. Nimm nur, was das Programm braucht.
4. Wähle unter **Gültig** 30 Tage, 90 Tage, 365 Tage oder **Unbegrenzt**.
5. Wähle **Token erzeugen** und kopiere es sofort. Es wird nicht noch einmal angezeigt.

![Der Dialog für ein neues Token mit Name und Berechtigungen](../../../../assets/screenshots/de/integrations/bot-token.webp)

| Berechtigung | Erlaubt |
| --- | --- |
| `spaces:read` | Name, Icon, Einstellungen und Emoji des Space lesen |
| `members:read` | Die Mitgliederliste, den Status der Mitglieder und die Gruppen lesen |
| `conversations:read` | Die Unterhaltungen sehen, denen er angehört, wer darin ist und ihre [Links](../messages/links.md) |
| `conversations:write` | Channels und die Links von Unterhaltungen anlegen und ändern, Mitglieder und Gruppen hinzufügen, verlassen, Direktnachrichten öffnen |
| `messages:read` | Nachrichten, Threads und Angeheftetes lesen und durchsuchen, Ereignisse in Echtzeit empfangen |
| `messages:write` | Nachrichten schreiben, bearbeiten und löschen, Tippen anzeigen |
| `reactions:write` | Reagieren |
| `pins:write` | Nachrichten anheften und lösen |
| `files:read` | Dateien herunterladen und die einer Unterhaltung auflisten |
| `files:write` | Dateien hochladen und löschen |

Beim Token siehst du, wann es zuletzt benutzt wurde. Brauchst du es nicht mehr oder ist es in falsche Hände geraten, wähle **Widerrufen**; wer es benutzt, wird sofort abgewiesen.

## Die API verwenden

Die Adresse jedes Aufrufs beginnt mit der eures Nacho und der ID des Space, die unter **Integrationen** als **Space-ID** steht:

```text
https://chat.example.com/api/v1/spaces/<Space-ID>/…
```

Die Beispiele erwarten diese Werte in der Umgebung:

```sh
export NACHO_API="https://chat.example.com/api/v1/spaces/<Space-ID>"
export NACHO_TOKEN="…"   # aus eurem Secret-Speicher
```

### Unterhaltungen finden

Braucht `conversations:read`. Die Antwort listet die Unterhaltungen des Bots mit ihren IDs auf.

```sh
curl "$NACHO_API/conversations" \
  --header "Authorization: Bearer $NACHO_TOKEN"
```

### Eine Nachricht senden

Braucht `messages:write`.

```sh
curl --request POST "$NACHO_API/conversations/<Unterhaltungs-ID>/messages" \
  --header "Authorization: Bearer $NACHO_TOKEN" \
  --header 'Content-Type: application/json' \
  --data "{\"clientId\": \"$(uuidgen)\", \"body\": \"Guten Morgen, <@Mitglieds-ID>!\"}"
```

`clientId` ist eine UUID, die du für jede Nachricht wählst. Wiederholst du einen Aufruf mit derselben, etwa nach einem Netzwerkfehler, wird die Nachricht nicht doppelt gesendet.

### Eine Nachricht kennzeichnen und um Bestätigung bitten

Gib beim Senden `priority` mit `important` oder `urgent` an, `acknowledgementRequested` oder beides. Antworten nehmen keins von beiden an.

```sh
curl --request POST "$NACHO_API/conversations/<Unterhaltungs-ID>/messages" \
  --header "Authorization: Bearer $NACHO_TOKEN" \
  --header 'Content-Type: application/json' \
  --data "{\"clientId\": \"$(uuidgen)\", \"body\": \"Wartung heute um 22 Uhr\", \"priority\": \"urgent\", \"acknowledgementRequested\": true}"
```

Wer die Nachricht [bestätigt](../messages/priority.md) hat und mit `state=missing` wer nicht, erfährt ein Token mit `messages:read` so:

```sh
curl "$NACHO_API/conversations/<Unterhaltungs-ID>/messages/<Nachrichten-ID>/acknowledgements?state=missing" \
  --header "Authorization: Bearer $NACHO_TOKEN"
```

Ein Bot selbst wird nie gebeten und bestätigt nichts.

### Nachrichten lesen

Braucht `messages:read`. Ohne `before` und `after` bekommst du die neuesten, die älteste davon zuerst.

```sh
curl "$NACHO_API/conversations/<Unterhaltungs-ID>/messages?limit=20" \
  --header "Authorization: Bearer $NACHO_TOKEN"
```

### Antworten und reagieren

| Aufgabe | Aufruf | Berechtigung |
| --- | --- | --- |
| In einem Thread antworten | `POST /conversations/{id}/messages/{messageId}/replies` | `messages:write` |
| Diese Antwort auch an den Channel senden | derselbe, mit `"alsoInConversation": true` | `messages:write` |
| Eine Nachricht des Bots bearbeiten | `PATCH /conversations/{id}/messages/{messageId}` | `messages:write` |
| Reagieren | `PUT /conversations/{id}/messages/{messageId}/reactions/{emoji}` | `reactions:write` |
| Eine Direktnachricht öffnen | `POST /direct-conversations` | `conversations:write` |
| Die Mitglieder auflisten | `GET /members` | `members:read` |

Alle Aufrufe, Felder und Antworten stehen in der [OpenAPI-Beschreibung](https://github.com/u-nik/nacho-chat/blob/main/apps/server/openapi/openapi.yaml). Du kannst sie in einen API-Client laden oder daraus Code erzeugen.

### Gut zu wissen

- Listen kommen seitenweise: `nextCursor` der Antwort ist der Wert von `cursor` für die nächste Seite.
- Fehler sind JSON mit `code`, `error` und `requestId`. Entscheide nach `code`, etwa `insufficient_scope`, wenn eine Berechtigung fehlt.
- Zu schnelle Aufrufe bekommen `429` mit dem Header `Retry-After`, der die Wartezeit in Sekunden nennt.
- Ein Inhalt darf bis zu 64 KiB groß sein. Dateien werden getrennt hochgeladen.

## Von neuen Nachrichten erfahren

Dafür gibt es zwei Wege, und keiner braucht ständiges Nachfragen:

- Ein [Event-Abonnement](./event-subscriptions.md): Nacho ruft eine Adresse von euch auf. Der einfachste Weg, wenn dein Programm von Nacho aus erreichbar ist.
- Die WebSocket-Verbindung unter `/ws` mit dem Token im Header `Authorization`: für Programme ohne eigene Adresse. Braucht `messages:read`.

## Einen Bot ändern oder entfernen

**Bearbeiten** ändert Name, Beschreibung und Bild. **Entfernen** nimmt den Bot aus dem Space: Seine Tokens gelten nicht mehr, und er verlässt alle Channels. Ein privater Channel, dem nur noch der Bot angehört, wird gelöscht. Was er geschrieben hat, bleibt.

## Grenzen

Ein Space hat höchstens 50 Bots, ein Bot höchstens 10 gültige Tokens.
