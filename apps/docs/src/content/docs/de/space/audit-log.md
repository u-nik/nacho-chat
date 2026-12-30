---
title: Audit-Protokoll
description: Wo steht, wer Mitglieder, Rollen, Channels, Einstellungen und Integrationen geändert hat, und was nicht im Protokoll steht.
---

Das Audit-Protokoll hält Änderungen am Space fest: wer was getan hat und wann. Lesen können es Owner und alle, deren [Rolle](./members-and-roles.md#eigene-rollen) **Audit-Protokoll lesen** erlaubt.

![Das Audit-Protokoll mit Filtern und den neuesten Einträgen](../../../../assets/screenshots/de/space/audit-log.webp)

## Das Protokoll öffnen

Öffne die **Einstellungen** des Space und wähle **Audit-Protokoll öffnen**. Darfst du die Einstellungen nicht ändern, findest du **Audit-Protokoll** im Menü hinter dem Namen des Space. Die neuesten Einträge stehen oben. **Aktualisieren** lädt, was seitdem geschehen ist.

## Das Protokoll einengen

- **Aktion** – eine Art von Änderung oder ein ganzes Thema wie Mitglieder oder Channels.
- **Ausgeführt von** – nur Änderungen einer Person.
- **Von** und **Bis** – ein Zeitraum in Tagen.

## Was festgehalten wird

| Thema | Beispiele |
| --- | --- |
| Space | Einstellungen und [Aufbewahrung](./retention.md) geändert, exportiert, gelöscht, wiederhergestellt; vom Betreiber der Installation [gesperrt](../installation/administration.md#einen-space-sperren) oder gelöscht, ohne Namen |
| Mitglieder | beigetreten (mit einer Einladung per E-Mail, einem Link oder über eine Domain), Rolle geändert, deaktiviert, entfernt, gegangen |
| Rollen | angelegt, mit den neuen und entzogenen Rechten geändert, gelöscht |
| Einladungen | gesendet, erneut gesendet, zurückgezogen |
| [Domains](./domains.md) | hinzugefügt, nachgewiesen, abgelaufen, entfernt |
| Channels | angelegt, archiviert, gelöscht, geteilt; Aufbewahrung geändert; Personen hinzugefügt und entfernt; wer schreiben darf |
| Nachrichten und Dateien | Nachrichten anderer gelöscht, Dateien blockiert |
| Gruppen und Emoji | angelegt, geändert, entfernt |
| [Importe](./import.md) | begonnen, beendet, abgebrochen, fehlgeschlagen |
| Integrationen | Bots, Tokens, Webhooks, Commands, Abonnements und Workflows angelegt, geändert und entfernt |
| [Verbundene Anwendungen](../integrations/ai-assistants.md) | verbunden, mit dem Recht zu lesen oder auch zu schreiben; beendet, mit dem Grund |

## Was nicht festgehalten wird

- Der Text von Nachrichten, auch der von gelöschten.
- Welche Nachrichten gelöscht wurden, weil ihre Frist vorbei war.
- Anmeldungen.
- Was eine verbundene Anwendung getan hat. Ihre Nachrichten zeigen es selbst, mit „via“ und ihrem Namen.
- Wer was gelesen hat. Auch das Lesen des Protokolls steht nicht darin.
- Die Namen privater Channels und Direktnachrichten, denen du nicht angehörst. Sie erscheinen nur mit einer Kennung.

Das Protokoll bleibt, solange es den Space gibt, und ist Teil seines [Exports](./export-and-deletion.md).
