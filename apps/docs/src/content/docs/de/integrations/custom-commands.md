---
title: Eigene Commands
description: Eigene Slash-Commands, die eines eurer Systeme aufrufen und als Bot antworten – Einrichtung, Aufruf, Antwort und wie du die Signatur prüfst.
---

Mit einem eigenen Command fragen alle aus dem Eingabefeld eines eurer Systeme: `/rechnung 1042` zeigt eine Rechnung, `/deploy website` startet eine Auslieferung. Nacho ruft eine Adresse von euch auf, und deren Antwort erscheint in der Unterhaltung.

Du brauchst ein kleines Programm, das über HTTP erreichbar ist und den Aufruf beantwortet. Diese Seite beschreibt beide Seiten.

## Einen Command anlegen

Du brauchst das Recht, [Bots zu verwalten](./overview.md#wer-sie-einrichten-darf).

1. Öffne das Menü des Space und wähle **Integrationen**.
2. Wähle unter **Commands** **Command anlegen**.
3. Gib den Namen ohne Schrägstrich ein, etwa `rechnung`: Kleinbuchstaben, Ziffern, `-` und `_`, bis zu 32 Zeichen.
4. Gib unter **Argumente** und **Beschreibung** ein, was das Eingabefeld zeigen soll, etwa `[Nummer]` und „Eine Rechnung zeigen“.
5. Gib die **Adresse** ein, die Nacho aufrufen soll.
6. Wähle unter **Bot**, wer antwortet: ein neuer oder ein vorhandener Bot.
7. Wähle **Anlegen** und kopiere das Secret sofort. Es wird nicht noch einmal angezeigt.

![Der Dialog für einen eigenen Command mit Argumenten, Beschreibung und Adresse](../../../../assets/screenshots/de/integrations/command.webp)

Der Command erscheint sofort in der Liste, die sich nach `/` öffnet. Alle außer Gästen können ihn ausführen, in jeder Unterhaltung, in der sie schreiben dürfen. Der Bot muss ihr nicht angehören.

Name, Argumente, Beschreibung und Adresse lassen sich später ändern, Bot und Secret nicht. Geht das Secret verloren, entferne den Command und lege ihn neu an.

### Erwähnungen als IDs

Schalte **Erwähnungen als IDs** ein, wenn die Argumente Personen oder Channels nennen. Dein System bekommt dann `<@Mitglieds-ID>` und `<#Unterhaltungs-ID>` statt der getippten Namen.

## Was dein System bekommt

Einen `POST` mit JSON:

```json
{
  "requestId": "…",
  "spaceId": "…",
  "conversationId": "…",
  "threadRootId": null,
  "member": { "id": "…", "name": "Anna Berger" },
  "command": "rechnung",
  "text": "1042",
  "responseUrl": "https://chat.example.com/hooks/commands/…",
  "responseUrlExpiresAt": "2026-12-14T09:00:00Z"
}
```

| Feld | Bedeutung |
| --- | --- |
| `text` | Was hinter dem Namen getippt wurde |
| `member` | Wer den Command ausgeführt hat, ohne E-Mail-Adresse |
| `threadRootId` | Die Nachricht, in deren Thread er getippt wurde, sonst `null` |
| `responseUrl` | Wohin spätere Antworten gehen |

Übergehe Felder, die du nicht kennst; es können welche dazukommen.

## Was dein System antwortet

Antworte innerhalb von 3 Sekunden mit einem Status von 200 bis 299:

```json
{ "responseType": "in_channel", "text": "Rechnung **1042** wurde am 12. Dezember bezahlt." }
```

| `responseType` | Wirkung |
| --- | --- |
| `ephemeral` | Nur wer den Command ausgeführt hat, sieht den Text; er wird nicht gespeichert |
| `in_channel` | Der Bot schreibt den Text in die Unterhaltung oder in den Thread |
| `none` oder ein leerer Inhalt | Nichts Sichtbares |

Dauert die Antwort zu lange oder ist sie ein Fehler, steht am Eingabefeld, dass der Command nicht geklappt hat.

### Später antworten

Dauert die Arbeit länger als 3 Sekunden, antworte mit einem leeren Inhalt oder einem kurzen Hinweis als `ephemeral` und schick das Ergebnis an `responseUrl`:

```sh
curl --request POST "$RESPONSE_URL" \
  --header 'Content-Type: application/json' \
  --data '{"text": "Die Auslieferung von **website** ist fertig."}'
```

Die Adresse gilt 30 Minuten und für 5 Nachrichten. Sie sind immer für alle in der Unterhaltung sichtbar.

## Die Signatur prüfen

Jeder, der die Adresse deines Systems kennt, könnte sie aufrufen. Prüfe deshalb, dass ein Aufruf von Nacho kommt. Commands, [Event-Abonnements](./event-subscriptions.md) und [Web-Requests von Workflows](./workflow-reference.md#einen-web-request-senden) sind alle gleich signiert.

| Header | Inhalt |
| --- | --- |
| `X-Nacho-Timestamp` | Zeit des Aufrufs in Sekunden seit 1970 |
| `X-Nacho-Signature` | `v1=` und der HMAC-SHA256 in Hexadezimalschreibweise |

Die Signatur wird mit dem Secret über `v1:`, den Zeitstempel, `:` und den Inhalt berechnet, genau wie er angekommen ist. Weise Aufrufe ab, deren Zeitstempel mehr als fünf Minuten abweicht.

```python
import hashlib
import hmac
import time


def is_from_nacho(secret: str, timestamp: str, signature: str, body: bytes) -> bool:
    """Prüft einen Aufruf. `body` ist der rohe Inhalt, vor dem Lesen als JSON."""
    if not timestamp.isdigit() or abs(time.time() - int(timestamp)) > 300:
        return False
    signed = b"v1:" + timestamp.encode() + b":" + body
    expected = "v1=" + hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)
```

Verwende das Secret als den Text, den du kopiert hast, ohne ihn zu dekodieren.

## Welche Adressen funktionieren

- `http://` oder `https://`, auf den Ports 80 und 443
- kein Benutzername und kein Passwort in der Adresse
- keine Weiterleitungen
- keine Systeme im internen Netz, außer die Betreiber eurer Installation haben sie freigegeben

## Wenn ein Command nicht läuft

Ein Command mit dem Zustand **Läuft nicht** nennt den Grund: Sein Bot wurde entfernt, ein eingebauter Command heißt jetzt genauso, oder die Betreiber haben ausgehende Aufrufe ausgeschaltet.

## Grenzen

Ein Space hat höchstens 100 eigene Commands.
