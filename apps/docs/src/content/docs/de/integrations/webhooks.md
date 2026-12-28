---
title: Webhooks
description: Einen Build-Server, eine Überwachung oder ein Skript mit einem einzigen HTTP-Aufruf in einen Channel schreiben lassen – Einrichtung, Format, Fehler und Beispiel.
---

Ein Webhook ist eine Adresse für einen Channel. Wer Text an sie schickt, schreibt als Bot in diesen Channel. Das ist der einfachste Weg, Meldungen anderer Systeme nach Nacho zu bringen.

![Eine Nachricht des Bots Build-Server in einem Channel, geschrieben über einen Webhook](../../../../assets/screenshots/de/integrations/webhook.webp)

## Einen Webhook anlegen

Du brauchst das Recht, [Bots zu verwalten](./overview.md#wer-sie-einrichten-darf), und musst Personen zum Channel hinzufügen dürfen. Wo [nur bestimmte Personen schreiben dürfen](../channels/manage.md#nur-bestimmte-personen-schreiben-lassen), musst du dazugehören; der Webhook schreibt dann dort, ohne dass sein Bot benannt ist.

1. Öffne das Menü des Channels und wähle **Webhooks**.
2. Wähle **Webhook anlegen**.
3. Wähle unter **Schreibt als** **Neuer Bot** und gib ihm einen Namen, oder nimm einen vorhandenen Bot.
4. Schalte **Darf @channel und @here verwenden** nur ein, wenn seine Nachrichten alle ansprechen müssen. Dafür musst du beides selbst verwenden dürfen.
5. Wähle **Webhook anlegen** und kopiere die Adresse sofort. Sie wird nicht noch einmal angezeigt.

![Der Dialog für einen neuen Webhook mit der Wahl des Bots und seinem Namen](../../../../assets/screenshots/de/integrations/webhook-create.webp)

:::caution
Wer die Adresse kennt, kann in den Channel schreiben. Bewahre sie auf wie ein Passwort: im Secret-Speicher des anderen Systems, nicht im Quelltext.
:::

## Eine Nachricht schreiben

Schick einen `POST` mit JSON an die Adresse:

```sh
curl --request POST "$NACHO_WEBHOOK_URL" \
  --header 'Content-Type: application/json' \
  --data '{
    "text": "Build 128 von **website** ist durch. [Bericht](https://ci.example.com/128)",
    "username": "Produktion",
    "iconEmoji": "🚀"
  }'
```

| Feld | Pflicht | Bedeutung |
| --- | --- | --- |
| `text` | ja | Die Nachricht, 1 bis 10.000 Zeichen, mit der [Formatierung](../messages/write.md) von Nachrichten in Markdown |
| `username` | nein | Ein Name, der neben dem des Bots steht, bis zu 80 Zeichen |
| `iconEmoji` | nein | Ein Emoji, das daneben steht |

Die Antwort ist `200` mit der Nachricht:

```json
{
  "id": "…",
  "permalink": "https://chat.example.com/…"
}
```

### Jemanden erwähnen

Namen wie `@Anna` bleiben gewöhnlicher Text. Verwende IDs:

| Schreib | Erwähnt |
| --- | --- |
| `<@Mitglieds-ID>` | ein Mitglied |
| `<@&Gruppen-ID>` | eine Gruppe |
| `<#Unterhaltungs-ID>` | einen Channel, als Link |
| `<@channel>`, `<@here>` | alle im Channel oder alle, die gerade online sind, sofern der Webhook das darf |

Die IDs bekommst du über die [API](./bots.md#die-api-verwenden).

### Doppelte Nachrichten vermeiden

Wiederholt euer System einen Aufruf nach einem Netzwerkfehler, schick den Header `Idempotency-Key` mit einem eigenen Wert mit, etwa der Nummer des Builds. Derselbe Schlüssel liefert die Nachricht des ersten Aufrufs, statt noch einmal zu schreiben.

## Fehler

| Antwort | Bedeutung |
| --- | --- |
| `400 invalid_request` | `text` fehlt oder ist zu lang, oder der Inhalt ist kein JSON; `fields` nennt die Stelle |
| `403 forbidden` | Der Text spricht `<@channel>`, `<@here>` oder eine große Gruppe an, und der Webhook darf das nicht |
| `404 not_found` | Die Adresse ist falsch, ersetzt oder widerrufen, oder der Bot ist nicht mehr im Channel |
| `409 conversation_archived` | Der Channel ist archiviert |
| `429 rate_limited` | Zu schnell: 10 Aufrufe auf einmal, danach einer pro Sekunde. Warte die Sekunden aus `Retry-After`. |

## Ersetzen oder widerrufen

In der Liste der Webhooks des Channels:

- **Neue Adresse** ersetzt die Adresse. Die alte gilt sofort nicht mehr; Bot und Einstellungen bleiben.
- **Widerrufen** beendet den Webhook endgültig. Der Bot und seine Nachrichten bleiben.

Ein Webhook mit dem Zustand **Inaktiv** schreibt nichts: Sein Bot wurde aus dem Channel genommen oder aus dem Space entfernt, oder der Channel ist archiviert. Füge den Bot wieder hinzu oder öffne den Channel wieder, dann funktioniert er wieder. Wurde der Bot aus dem Space entfernt, lege einen neuen Webhook an.

## Grenzen

Ein Channel hat höchstens 10 Webhooks. Ein Aufruf darf bis zu 64 KiB groß sein. Dateien lassen sich über einen Webhook nicht schicken; dafür gibt es einen [Bot](./bots.md).

## Verwandte Seiten

- [Workflow über einen Webhook](./workflow-reference.md#von-einem-anderen-system-starten): wenn auf den Aufruf mehr als eine Nachricht folgen soll
- [Bots und die API](./bots.md): wenn das System auch lesen oder Nachrichten ändern soll
