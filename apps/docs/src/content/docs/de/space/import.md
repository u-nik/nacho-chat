---
title: Import aus Slack
description: Wie ein Owner die öffentlichen Channels eines Workspace aus Slack mit ihrem Verlauf in einen Space holt, wem die Nachrichten danach gehören und was nicht mitkommt.
---

Ein Team, das von Slack umzieht, nimmt den Verlauf seiner öffentlichen Channels mit: Nachrichten und Antworten mit Personen und Zeiten, Reaktionen und angeheftete Nachrichten. Die Suche findet sie von da an. Importieren können nur Owner, und zwar in einen Space, den es schon gibt.

## Den Export aus Slack holen

Nacho liest die Datei, die Slack selbst erstellt. Mit Slack verbindet es sich nie.

1. Wähle in Slack in der Seitenleiste „Administrator:in“, dann „Workspace-Einstellungen“, „Sicherheit“ und „Daten importieren und exportieren“. Das kann nur, wer den Workspace verwaltet.
2. Wähle auf dem Tab „Export“ den Datumsbereich und „Export starten“.
3. Slack schreibt dir eine E-Mail, sobald der Export fertig ist. Lade die ZIP-Datei über den Link darin herunter.

## Den Export importieren

![Was in einem Export steht: die Channels zur Auswahl, mit ihren Nachrichten und neuen Namen](../../../../assets/screenshots/de/space/import.webp)

1. Öffne die **Einstellungen** des Space und wähle **Import öffnen**.
2. Wähle **ZIP-Datei auswählen** und nimm die Datei, wie sie ist. Du musst sie nicht entpacken. Lass den Tab offen, bis sie hochgeladen ist; inzwischen kannst du woanders in Nacho weitermachen.
3. Sieh dir an, was im Export steht. In deinem Space hat sich noch nichts geändert.
4. Wähle die Channels aus und ändere ihre Namen, wenn du möchtest. Hat der Space schon einen Channel mit diesem Namen, bekommt der neue die Endung `-slack`.
5. Starte den Import mit dem Button am Ende der Seite.

Die Channels erscheinen zusammen, sobald alle fertig sind. Bis dahin sieht sie niemand. Du kannst die Seite verlassen: Eine E-Mail sagt dir, wie es ausgegangen ist, und die Seite behält den Bericht. **Import abbrechen** entfernt alles, was schon geschrieben war.

Niemand wird benachrichtigt, und nichts zählt als ungelesen.

## Was aus den Channels wird

Importierte Channels sind neu und öffentlich, und du bist ihr einziges Mitglied. Alle anderen finden sie unter **Channels durchstöbern** und treten bei. Die Suche umfasst nur Channels, denen man angehört: Wer im Verlauf suchen möchte, tritt also zuerst bei. Sollen alle auf einmal hinein, mach den Channel zum [Standard-Channel](../channels/manage.md#standard-channels-und-der-haupt-channel).

Wer beitritt, darf dort schreiben. In einem Channel für Ankündigungen kannst du nach dem Import [nur bestimmte Personen schreiben lassen](../channels/manage.md#nur-bestimmte-personen-schreiben-lassen).

Ein Channel, der in Slack archiviert ist, ist es auch hier. Beitreten kann ihm erst jemand, wenn du ihn wiederherstellst.

Löscht dein Space die Nachrichten seiner Channels nach einer [Frist](./retention.md), sind importierte Channels davon ausgenommen, sonst wäre ihr Verlauf zum größten Teil nach einer Stunde weg. Jeder von ihnen bewahrt seine Nachrichten unbegrenzt auf, bis ein Owner ihm [eine eigene Frist](./retention.md#ein-channel-mit-eigener-frist) gibt oder ihn dem Space folgen lässt. Das steht auch in der E-Mail am Ende und im [Audit-Log](./audit-log.md).

## Wem die Nachrichten gehören

- Wer die E-Mail-Adresse eines aktiven Mitglieds hat, ist dieses Mitglied: Die Nachrichten sind seine.
- Alle anderen stehen mit ihrem Namen an ihren Nachrichten, mit dem Zusatz **Importiert**. Sie haben kein Konto und keine Rechte, stehen nicht unter den Mitgliedern und lassen sich nicht erwähnen.
- Tritt später jemand mit dieser Adresse bei und hat sie bestätigt, gehören die Nachrichten dieser Person, und der Zusatz verschwindet. Du kannst also erst importieren und danach einladen.
- Jeder Bot und jede App des Workspace erscheint als eine solche Person.

Die Adressen aus dem Workspace sehen nur Owner.

## Was nicht mitkommt

- Private Channels und Direktnachrichten.
- Dateien. Die Nachricht nennt jede von ihnen mit ihrer Größe.
- Die eigenen Emoji des Workspace: In Nachrichten bleiben sie als `:name:` stehen, Reaktionen mit ihnen entfallen.
- Meldungen von Slack selbst, etwa wer einem Channel beigetreten ist.

Aus einer Nachricht mit mehr als 10.000 Zeichen werden mehrere hintereinander.

## Grenzen

- Die ZIP-Datei hat höchstens 1 GB. Nacho löscht sie, sobald der Import zu Ende ist, spätestens nach 7 Tagen.
- Ein Import zur selben Zeit und höchstens 10 am Tag je Space.
- Ein Space hat höchstens 1.000 Channels.
- Denselben Export noch einmal zu importieren, legt die Channels ein zweites Mal an; Neues kommt dabei nicht hinzu.

## Der Import ist fehlgeschlagen

Im Space ist nichts davon geblieben, und die Seite nennt den Grund. Steht dort, dass die Datei kein Export eines Workspace aus Slack ist, nimm die ZIP-Datei genau so, wie Slack sie geliefert hat.
