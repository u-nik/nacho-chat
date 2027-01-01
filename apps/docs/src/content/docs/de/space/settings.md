---
title: Einstellungen eines Space
description: Alle Einstellungen eines Space und wer sie ändern kann, von Speicher, Name und Icon über Einladungslinks und verbundene Anwendungen bis zu Vorschauen für Links, gesehenen Direktnachrichten, Formeln und der Sprache der Suche.
---

Owner, Admins und alle, deren [Rolle](./members-and-roles.md#eigene-rollen) **Space verwalten** erlaubt, öffnen das Menü hinter dem Namen des Space und wählen **Einstellungen**. Einige Abschnitte am Ende der Seite sehen nur Owner.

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

## Einladungen

**Einladungslinks erlauben** ist anfangs an. Ausgeschaltet lassen sich Links weder erzeugen noch nutzen; [Einladungen per E-Mail](./invitations.md#per-e-mail-einladen) und die [Domains des Space](./domains.md) gehen weiterhin.

## Verbundene Anwendungen

**Diesen Space für Anwendungen öffnen** ist anfangs aus, und nur Owner ändern es. Ist es an, kann jedes Mitglied eine Anwendung seiner Wahl, etwa einen KI-Assistenten, hier als sich selbst handeln lassen. Wer diese Anwendung anbietet, erhält, was sie liest: alles, was die Person hier sieht, auch private Channels und Direktnachrichten. Solange es aus ist, erreicht keine Anwendung den Space. Mehr dazu unter [Einen KI-Assistenten verbinden](../integrations/ai-assistants.md#einen-space-für-anwendungen-öffnen).

Der Abschnitt fehlt, wenn die Installation verbundene Anwendungen ausgeschaltet hat.

## Nachrichten

**Vorschauen für Links** entscheidet, ob Nacho zu Links in Nachrichten eine Karte zeigt. Dafür ruft der Server die verlinkte Seite auf. Der Schalter fehlt, wenn die Installation solche Aufrufe nicht erlaubt.

**Zeigen, wer eine Direktnachricht gesehen hat** entscheidet, ob die Mitglieder dieses Space sehen, [dass die anderen ihre Direktnachrichten gesehen haben](../channels/direct-messages.md#sehen-wer-deine-nachricht-gesehen-hat). Ist der Schalter aus, sieht es niemand mehr, auch nicht für frühere Nachrichten, und Nacho löscht, was es dazu in diesem Space gespeichert hatte. Solange er an ist, kann es jede Person [für sich ausschalten](../account/profile.md#für-dich-behalten-was-du-gesehen-hast).

## Formeln

**Formeln zeichnen** ist anfangs aus, und nur Owner ändern es. Ist es an, hat das Nachrichtenfeld einen Knopf für [Formeln](../messages/write.md#formeln), und eine Nachricht zeigt als Formel, was darin zwischen `$$` und `$$` steht, auch eine frühere. Wer eine Formel sieht, lädt dann einmal im Browser, was sie zeichnet: vor allem eine Schrift von 390 kB. Solange es aus ist, lädt das niemand, und der Text bleibt, wie er getippt wurde. Eine Formel, die jemand in dieser Zeit im formatierten Feld getippt oder geändert hat, muss vielleicht neu geschrieben werden, weil Zeichen wie `\{` dort Text waren. Das [Audit-Protokoll](./audit-log.md) hält die Änderung fest.

## Selbstlöschende Nachrichten

**Selbstlöschende Nachrichten erlauben** ist anfangs aus, und nur Owner ändern es. Ist es an, können alle in Channels und Direktnachrichten eine Nachricht senden, die verdeckt ist, bis man sie öffnet, und kurz danach weg: [Selbstlöschende Nachrichten](../messages/self-deleting.md). Schaltest du es aus, kann niemand neue senden; schon gesendete bleiben, bis ihre Zeit vorbei ist. Das [Audit-Protokoll](./audit-log.md) hält die Änderung fest.

## Suche

**Suchsprache** ist Deutsch oder Englisch und bestimmt, welche Formen eines Worts die Suche erkennt. Nach einer Änderung dauert es einen Moment, bis ältere Nachrichten so gefunden werden.

## Rollen

**Rollen öffnen** führt zu der Seite, auf der steht, [was Mitglieder und Gäste dürfen](./members-and-roles.md#was-mitglieder-und-gäste-dürfen), und zu den Rollen des Space.

## Nur für Owner

- **Aufbewahrung**: [nach wie vielen Tagen Nachrichten gelöscht werden](./retention.md).
- **Domains**: [alle mit einer Adresse eurer Firma beitreten lassen](./domains.md).
- **Audit-Protokoll**: [wer was geändert hat](./audit-log.md). Auch eine Rolle kann erlauben, es zu lesen.
- **Import aus Slack**: [die Channels eines Workspace holen](./import.md).
- **Export**: [den Space herunterladen](./export-and-deletion.md#einen-space-exportieren).
- **Gefahrenzone**: [den Space löschen](./export-and-deletion.md#einen-space-löschen).

## Zwei Personen zur selben Zeit

Hat jemand anderes gespeichert, während du noch bearbeitest, sagt Nacho es dir und lässt dich zwischen **Neuen Stand laden** und **Meine Änderungen übernehmen** wählen.
