---
title: Event-Abonnements
description: Nacho meldet deinem System neue Nachrichten, Reaktionen und Mitglieder – Events, Format, Zustellung, Wiederholungen und Zustände.
---

Mit einem Event-Abonnement ruft Nacho eine Adresse von euch auf, sobald in den Unterhaltungen eines Bots etwas passiert. Dein Programm muss weder nachfragen noch eine Verbindung offen halten.

Ein typischer Fall: Ein Bot antwortet, sobald ihn jemand erwähnt. Das Abonnement bringt die Nachricht, und das Programm antwortet über die [API](./bots.md).

Soll ein Stichwort oder eine Reaktion nur etwas starten, geht das mit einem [Workflow](./workflows.md) ohne Programmieren.

## Ein Abonnement anlegen

Du brauchst das Recht, [Bots zu verwalten](./overview.md#wer-sie-einrichten-darf). Dein System muss schon erreichbar sein, denn Nacho prüft die Adresse beim Anlegen.

1. Öffne das Menü des Space und wähle **Integrationen**.
2. Wähle beim Bot unter **Event-Abonnements** **Abonnement anlegen**.
3. Gib die **Adresse** ein und wähle die **Events**.
4. Wähle **Anlegen**. Nacho schickt eine Challenge an die Adresse, siehe [unten](#die-challenge-beantworten).
5. Kopiere das Secret sofort. Es wird nicht noch einmal angezeigt.
6. Wähle **Test-Event senden**, um zu sehen, ob ein Aufruf ankommt.

![Der Dialog für ein Abonnement mit der Adresse und der Liste der Events](../../../../assets/screenshots/de/integrations/subscription.webp)

Der Bot erfährt nur von Unterhaltungen, denen er angehört, und nie von dem, was er selbst tut.

## Events

| Event | `type` |
| --- | --- |
| **Nachricht geschrieben** | `message.created` |
| **Nachricht geändert** | `message.changed` |
| **Nachricht gelöscht** | `message.deleted` |
| **Reaktion hinzugefügt** | `reaction.added` |
| **Reaktion entfernt** | `reaction.removed` |
| **Bot hinzugefügt**, zu einer Unterhaltung | `bot.added` |
| **Bot entfernt**, aus einer Unterhaltung | `bot.removed` |
| **Mitglied beigetreten**, einer Unterhaltung des Bots | `member.joined` |
| **Mitglied gegangen**, aus einer Unterhaltung des Bots | `member.left` |
| **Bot erwähnt**, mit seinem Namen | `bot.mentioned` |

Von Nachrichten, die ein Space löscht, weil ihre [Frist](../space/retention.md) vorbei ist, erzählt kein Event. Eine [selbstlöschende Nachricht](../messages/self-deleting.md) kommt ohne ihren Text an und ohne **Bot erwähnt**: Ihr `body` ist leer, und `selfDeleting` ist gesetzt.

Neben den gewählten bekommt jedes Abonnement drei weitere Arten von Aufrufen: `challenge`, `resync` und `test`.

## Was dein System bekommt

Einen `POST` mit JSON. Jedes Feld ist immer da; was zu einem Event nicht passt, ist `null`.

```json
{
  "type": "bot.mentioned",
  "deliveryId": "…",
  "subscriptionId": "…",
  "spaceId": "…",
  "botId": "…",
  "occurredAt": "2026-12-14T08:30:00Z",
  "conversationId": "…",
  "actorId": "…",
  "message": { "id": "…", "body": "<@…> welcher Build ist live?" },
  "revision": 7,
  "reaction": null,
  "member": null,
  "challenge": null,
  "gapStart": null,
  "gapEnd": null
}
```

`message` ist hier gekürzt. Es hat dieselben Felder wie in der [API](./bots.md#die-api-verwenden).

| Header | Inhalt |
| --- | --- |
| `X-Nacho-Event` | Der `type` |
| `X-Nacho-Delivery-Id` | Die `deliveryId` |
| `X-Nacho-Timestamp`, `X-Nacho-Signature` | Die [Signatur](./custom-commands.md#die-signatur-prüfen) mit dem Secret des Abonnements |

Antworte innerhalb von 5 Sekunden mit einem Status von 200 bis 299. Dauert die Arbeit länger, antworte zuerst und arbeite danach.

## Die Challenge beantworten

Bevor ein Abonnement angelegt wird, wieder eingeschaltet wird oder eine neue Adresse bekommt, schickt Nacho einen Aufruf mit dem `type` `challenge`. Dein System antwortet innerhalb von 5 Sekunden mit demselben Wert:

```json
{ "challenge": "der Wert aus dem Aufruf" }
```

Bei der ersten Challenge kennt dein System das Secret noch nicht. Beantworte sie, ohne die Signatur zu prüfen.

## Aufrufe richtig verarbeiten

- Doppelt: Ein Aufruf kann mehrmals ankommen. Merk dir die `deliveryId` und verwirf eine bekannte.
- Außer der Reihe: Ein Aufruf kann einen anderen überholen. Hast du eine Nachricht schon mit höherer `revision`, verwirf den älteren Stand.
- Lücken: Nach einem `resync` fehlen Aufrufe zwischen `gapStart` und `gapEnd`. Lade über die API nach, was du brauchst.
- Unbekannte Felder: Übergehe sie; es können welche dazukommen.

## Wiederholungen und Zustände

Kommt ein Aufruf nicht an, versucht Nacho es erneut: nach 15 Sekunden, dann mit wachsenden Pausen von bis zu einer Stunde, 24 Stunden lang.

| Zustand | Bedeutung |
| --- | --- |
| **Aktiv** | Aufrufe gehen raus |
| **Pausiert** | Mehr als 1.000 Aufrufe haben gewartet. Eine Minute lang kommt nichts Neues dazu, dann folgt ein `resync`. |
| **Abgeschaltet** | 24 Stunden lang kam kein Aufruf an. Der Bot meldet es den Ownern und der Person, die das Abonnement angelegt hat, per Direktnachricht. Repariere das System und wähle **Wieder einschalten**. |
| **Aus** | Die Betreiber der Installation haben ausgehende Aufrufe ausgeschaltet |

**Letzte Aufrufe** zeigt die letzten 100 Aufrufe aus 7 Tagen mit Status, Dauer und Zahl der Versuche, ohne ihren Inhalt. Sieh dort zuerst nach, wenn etwas nicht ankommt.

## Ändern oder entfernen

- **Bearbeiten** ändert Adresse und Events. Eine neue Adresse muss die Challenge beantworten.
- **Neues Secret** ersetzt das Secret sofort, auch für wartende Aufrufe.
- **Entfernen** beendet das Abonnement. Wartende Aufrufe gehen nicht mehr raus.

## Grenzen

Ein Bot hat höchstens 5 Abonnements. Alle Abonnements eines Space zusammen rufen höchstens 600-mal in der Minute auf; was darüber liegt, kommt später an. Antwortet eine Adresse fünfmal hintereinander nicht rechtzeitig, lässt Nacho sie 30 Sekunden in Ruhe, danach jedes Mal länger, bis zu zehn Minuten. Für die Adresse gelten [dieselben Regeln](./custom-commands.md#welche-adressen-funktionieren) wie bei Commands.
