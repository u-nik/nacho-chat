---
title: Dateien
description: Wie du Dateien und Bilder sendest, alle Dateien einer Unterhaltung findest, was die Prüfung auf Viren bedeutet, wer eine Datei öffnen kann und wie du eine entfernst.
---

![Das Eingabefeld mit zwei angehängten Dateien, jede mit Name und Größe](../../../../assets/screenshots/de/messages/files.webp)

## Dateien senden

1. Wähle **Dateien anhängen** (die Büroklammer), zieh Dateien in die Unterhaltung oder füge sie aus der Zwischenablage ein.
2. Warte, bis sie hochgeladen sind. Schreib einen Text dazu, wenn du magst.
3. Sende die Nachricht.

Eine Nachricht kann auch nur aus Dateien bestehen. Bilder in PNG, JPEG, GIF und WebP erscheinen im Verlauf, und Aufnahmen als MP4, M4A oder WebM [spielen dort](./clips.md#einen-clip-abspielen). Andere Dateien erscheinen als Karte mit Name, Typ und Größe. Klick auf ein Bild, um es in einem neuen Tab zu öffnen; der Knopf zum Herunterladen an der Karte speichert die Datei.

## Alle Dateien einer Unterhaltung finden

Klick in der Kopfzeile der Unterhaltung neben der Nadel auf **Dateien** oder drück <kbd>Mod</kbd>+<kbd>Umschalt</kbd>+<kbd>E</kbd>. In einem schmalen Fenster steht **Dateien** im Menü mit den drei Punkten.

![Die Spalte mit allen Dateien eines Channels neben der Unterhaltung](../../../../assets/screenshots/de/messages/all-files.webp)

Die Liste zeigt, was in Nachrichten und in Threads gesendet wurde, das Neueste zuerst. Schränk sie auf **Bilder** oder **Andere Dateien** ein, oder gib einen Teil des Namens ein.

Ein Klick öffnet die Datei oder lädt sie herunter. Die Sprechblase daneben führt zu der Nachricht, mit der sie kam.

Dateien, die noch geprüft werden, blockiert sind oder gelöscht wurden, stehen nicht in der Liste.

## Die Prüfung auf Viren

Hat deine Installation einen Virenscanner, wird jede Datei geprüft, bevor sie jemand öffnen kann. Ohne ihn steht an jeder Datei **Nicht geprüft**.

| An der Datei steht | Bedeutung |
| --- | --- |
| **Wird geprüft …** | Die Prüfung läuft, meist nur Sekunden. Öffnen lässt sich die Datei noch nicht. |
| **Blockiert** | Die Prüfung hat etwas gefunden. Niemand kann die Datei öffnen, und wer sie gesendet hat, erfährt den Grund. |
| **Nicht geprüft** | Es gibt keinen Scanner, oder er kann nicht hineinsehen, zum Beispiel weil ein Archiv verschlüsselt ist. Die Datei lässt sich öffnen; tu das nur, wenn du dem Absender vertraust. |

Ein Bild, das nicht geprüft wurde, erscheint als Karte zum Herunterladen, nicht als Bild im Verlauf. Deine Installation kann entscheiden, solche Bilder trotzdem zu zeigen; sie stehen dann in einem Rahmen mit dem Hinweis **Nicht geprüft**. Ein Bild, das davor gesendet wurde, bleibt eine Karte: Sende es noch einmal, außer es ist zu groß, um überhaupt zu erscheinen ([Grenzen](../reference/limits.md#dateien-und-bilder)).

## Wer eine Datei öffnen kann

Genau die Personen, die die Unterhaltung lesen können, in der sie gesendet wurde. Eine kopierte Adresse funktioniert für niemanden sonst. Wird die Nachricht [weitergeleitet](./forward.md), geht eine Kopie der Datei mit, für alle, die sie dort lesen können.

## Eine Datei entfernen

Öffne das Menü mit den drei Punkten an der Datei und wähle **Datei entfernen**. Der Text und die anderen Dateien bleiben. Das kann, wer die Datei gesendet hat, und wer [Nachrichten anderer löschen](../reference/permissions.md#nachrichten) darf. Hat die Nachricht weder Text noch eine andere Datei, lösche stattdessen die Nachricht. Aus einer [weitergeleiteten Nachricht](./forward.md) lässt sich keine einzelne Datei entfernen.

Mit einer Nachricht werden auch ihre Dateien gelöscht.

## Grenzen

| Grenze | Wert |
| --- | --- |
| Dateien je Nachricht | 10 |
| Größe einer Datei | 100 MB |
| Dateien je Person und Stunde in einem Space | 200 |
| Speicher eines Space | 5 GB |
| Speicher eines Space mit gelöschten Dateien | 10 GB |

Sind die 5 GB voll, kann niemand mehr hochladen, bis Dateien oder Nachrichten gelöscht sind. Eine gelöschte Datei macht dort sofort Platz, Nacho bewahrt sie aber noch 30 Tage auf. Erreichen alle Dateien zusammen, auch diese, die 10 GB, geht das Hochladen erst wieder, wenn alte Dateien endgültig entfernt sind. Owner, Admins und alle, deren [Rolle](../space/members-and-roles.md#eigene-rollen) **Space verwalten** erlaubt, sehen beides unter **Speicher** in den [Einstellungen](../space/settings.md#speicher).

## Verwandte Seiten

- [Audio- und Videoclips](./clips.md) nimmst du im Eingabefeld auf.
- Die [Suche](./search.md) findet Dateien in allen deinen Unterhaltungen nach ihrem Namen, nicht nach ihrem Inhalt.
- [Links in einer Unterhaltung](./links.md) halten Seiten griffbereit.
