---
title: Einen Space exportieren und löschen
description: Wie Owner den Inhalt eines Space als Datei herunterladen, den Space löschen und innerhalb von 30 Tagen wiederherstellen.
---

Beides ist Ownern vorbehalten und steht am Ende der **Einstellungen** des Space. Hat der Betreiber der Installation den [Space gesperrt](../reference/troubleshooting.md#mein-space-ist-gesperrt), findest du beides auf der Seite, die das sagt.

## Einen Space exportieren

Wähle **Space exportieren**. Du bekommst eine JSON-Datei mit

- Einstellungen, Emoji, Workflows und dem Audit-Protokoll,
- allen Mitgliedern mit ihren E-Mail-Adressen, auch den ehemaligen, und den Titeln und Telefonnummern derer, die noch im Space sind,
- allen öffentlichen Channels und den Unterhaltungen, denen du selbst angehörst, mit Nachrichten, Antworten, Reaktionen, angehefteten Nachrichten und Links.

Nicht enthalten sind

- private Channels und Direktnachrichten anderer,
- der Inhalt von Dateien; sie stehen mit Name, Größe und einem Link darin, der gilt, solange es den Space gibt; im Export eines gesperrten Space fehlen diese Links,
- gelöschte Nachrichten und Channels, geplante Nachrichten, Entwürfe und das, was Mitglieder für sich gespeichert oder eingestellt haben, etwa ihre Schlüsselwörter.

Jeder Export steht im [Audit-Protokoll](./audit-log.md).

## Einen Space löschen

1. Geh in den Einstellungen zu **Gefahrenzone** und wähle **Space löschen …**.
2. Gib zur Bestätigung die Adresse des Space ein.
3. Wähle **Space löschen**.

Alle Mitglieder verlieren sofort den Zugang, und alle Owner erfahren es per E-Mail. Die Adresse bleibt vergeben.

:::tip
Wenn du nur selbst gehen willst, musst du den Space nicht löschen: [Einen Space verlassen](../start/spaces.md#einen-space-verlassen).
:::

## Einen gelöschten Space wiederherstellen

30 Tage lang sehen alle Owner den Space noch in der Space-Leiste, als gelöscht markiert.

1. Öffne den Space.
2. Wähle **Wiederherstellen**. Alles ist wieder da wie zuvor, außer den Verbindungen zu anderen Spaces: [Teile diese Channels](../channels/shared-channels.md) neu. Hat der Space eine [Frist für seine Nachrichten](./retention.md), läuft sie in diesen Tagen weiter.

Bis dahin kannst du auch **Vorher exportieren** wählen. Dieser Export enthält keine Links zu Dateien. Nach 30 Tagen wird der Space mit allen Nachrichten und Dateien endgültig entfernt. Hat das begonnen, kann ihn niemand mehr wiederherstellen oder exportieren.
