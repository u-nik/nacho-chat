---
title: Audit-Protokoll
description: Wo Owner sehen, wer Mitglieder, Rollen, Channels, Einstellungen und Integrationen geändert hat, und was nicht im Protokoll steht.
---

Das Audit-Protokoll hält Änderungen am Space fest: wer was getan hat und wann. Lesen können es nur Owner.

![Das Audit-Protokoll mit Filtern und den neuesten Einträgen](../../../../assets/screenshots/de/space/audit-log.webp)

## Das Protokoll öffnen

Öffne die **Einstellungen** des Space und wähle **Audit-Protokoll öffnen**. Die neuesten Einträge stehen oben. **Aktualisieren** lädt, was seitdem geschehen ist.

## Das Protokoll einengen

- **Aktion** – eine Art von Änderung oder ein ganzes Thema wie Mitglieder oder Channels.
- **Ausgeführt von** – nur Änderungen einer Person.
- **Von** und **Bis** – ein Zeitraum in Tagen.

## Was festgehalten wird

| Thema | Beispiele |
| --- | --- |
| Space | Einstellungen geändert, exportiert, gelöscht, wiederhergestellt |
| Mitglieder | Rolle geändert, deaktiviert, entfernt, gegangen |
| Einladungen | gesendet, angenommen, zurückgezogen |
| Channels | angelegt, archiviert, gelöscht, geteilt; Personen hinzugefügt und entfernt |
| Nachrichten und Dateien | Nachrichten anderer gelöscht, Dateien blockiert |
| Gruppen und Emoji | angelegt, geändert, entfernt |
| Integrationen | Bots, Tokens, Webhooks, Commands, Abonnements und Workflows angelegt, geändert und entfernt |

## Was nicht festgehalten wird

- Der Text von Nachrichten, auch der von gelöschten.
- Anmeldungen.
- Wer was gelesen hat. Auch das Lesen des Protokolls steht nicht darin.
- Die Namen privater Channels und Direktnachrichten, denen du nicht angehörst. Sie erscheinen nur mit einer Kennung.

Das Protokoll bleibt, solange es den Space gibt, und ist Teil seines [Exports](./export-and-deletion.md).
