---
title: Einstellungen eines Space
description: Alle Einstellungen, die Owner und Admins ändern können, von Speicher, Name und Icon über die Rechte der Mitglieder und Gäste und verbundene Anwendungen bis zu Vorschauen für Links und der Sprache der Suche.
---

Owner und Admins öffnen das Menü hinter dem Namen des Space und wählen **Einstellungen**. Einige Abschnitte am Ende der Seite sehen nur Owner.

![Die Einstellungen eines Space mit der Zahl der Mitglieder, dem Speicher, Name und Icon](../../../../assets/screenshots/de/space/settings.webp)

Änderungen gelten nach **Speichern**. Das Bild gilt sofort.

## Speicher

**In Benutzung** zählt zu den 5 GB des Space. **Nach dem Löschen aufbewahrt** sind Dateien, die jemand gelöscht hat und die Nacho nach 30 Tagen endgültig entfernt. **Alle Dateien zusammen, mit Vorschaubildern** dürfen 10 GB belegen. Ist eine der beiden Grenzen erreicht, kann niemand hochladen: [Dateien](../messages/files.md#grenzen).

## Allgemein

| Einstellung | Bedeutung |
| --- | --- |
| **Name** | Lässt sich jederzeit ändern. |
| **Icon** | Ein Emoji. Ohne eines stehen dort die Initialen des Namens. |
| **Bild als Icon** | Hat Vorrang vor dem Emoji. |
| **Adresse** | Steht seit dem Anlegen fest. |

## Rechte der Mitglieder und Gäste

Owner und Admins dürfen das alles ohnehin. Die Schalter entscheiden, ob auch Mitglieder es dürfen.

| Schalter | Anfangs | Was er erlaubt |
| --- | --- | --- |
| **Mitglieder dürfen einladen** | aus | Neue Mitglieder per E-Mail und mit einem Link einladen und offene Einladungen sehen. Gäste laden weiterhin nur Owner und Admins ein. |
| **Einladungslinks erlauben** | an | Ausgeschaltet lassen sich Links weder erzeugen noch nutzen. Einladungen per E-Mail und die [Domains des Space](./domains.md) gehen weiterhin. |
| **Mitglieder dürfen Channels anlegen** | an | Öffentliche und private Channels anlegen. |
| **Mitglieder dürfen @channel und @here verwenden** | an | Einen ganzen Channel oder eine Gruppe mit mehr als 50 Personen ansprechen. |
| **Mitglieder dürfen Gruppen anlegen** | aus | Gruppen anlegen und die eigenen verwalten. |
| **Mitglieder dürfen Emoji hinzufügen** | an | Emoji hinzufügen. Wer eines hinzugefügt hat, kann es immer entfernen. |
| **Mitglieder dürfen Bots verwalten** | aus | Bots, Tokens, Webhooks, Commands, Abonnements und Workflows verwalten. |
| **Gäste dürfen @channel und @here verwenden** | aus | Wirkt nur, wenn es auch Mitglieder dürfen. |

:::note
**Mitglieder dürfen Bots verwalten** ist ein weitreichendes Recht: Ein Bot kann jeden Channel lesen, zu dem er hinzugefügt wird, und weitergeben, was dort steht. Lass es aus, solange Mitglieder es nicht wirklich brauchen.
:::

## Verbundene Anwendungen

**Diesen Space für Anwendungen öffnen** ist anfangs aus, und nur Owner ändern es. Ist es an, kann jedes Mitglied eine Anwendung seiner Wahl, etwa einen KI-Assistenten, hier als sich selbst handeln lassen. Wer diese Anwendung anbietet, erhält, was sie liest: alles, was die Person hier sieht, auch private Channels und Direktnachrichten. Solange es aus ist, erreicht keine Anwendung den Space. Mehr dazu unter [Einen KI-Assistenten verbinden](../integrations/ai-assistants.md#einen-space-für-anwendungen-öffnen).

Der Abschnitt fehlt, wenn die Installation verbundene Anwendungen ausgeschaltet hat.

## Nachrichten

**Vorschauen für Links** entscheidet, ob Nacho zu Links in Nachrichten eine Karte zeigt. Dafür ruft der Server die verlinkte Seite auf. Der Schalter fehlt, wenn die Installation solche Aufrufe nicht erlaubt.

## Suche

**Suchsprache** ist Deutsch oder Englisch und bestimmt, welche Formen eines Worts die Suche erkennt. Nach einer Änderung dauert es einen Moment, bis ältere Nachrichten so gefunden werden.

## Nur für Owner

- **Aufbewahrung**: [nach wie vielen Tagen Nachrichten gelöscht werden](./retention.md).
- **Domains**: [alle mit einer Adresse eurer Firma beitreten lassen](./domains.md).
- **Audit-Protokoll**: [wer was geändert hat](./audit-log.md).
- **Import aus Slack**: [die Channels eines Workspace holen](./import.md).
- **Export**: [den Space herunterladen](./export-and-deletion.md#einen-space-exportieren).
- **Gefahrenzone**: [den Space löschen](./export-and-deletion.md#einen-space-löschen).

## Zwei Personen zur selben Zeit

Hat jemand anderes gespeichert, während du noch bearbeitest, sagt Nacho es dir und lässt dich zwischen **Neuen Stand laden** und **Meine Änderungen übernehmen** wählen.
