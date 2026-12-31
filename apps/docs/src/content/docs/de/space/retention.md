---
title: Aufbewahrung
description: Wie Owner einen Space oder einen Channel seine Nachrichten nach einer Zahl von Tagen löschen lassen, ab wann eine Änderung gilt, was gelöscht wird und was noch eine Weile im Speicher und in Backups bleibt.
---

Ein Space bewahrt seine Nachrichten unbegrenzt auf, bis ein Owner eine Frist setzt. Von da an löscht Nacho jede Nachricht, die älter ist, für alle und endgültig. Das ist für Unternehmen gedacht, die ihre Chats nicht für immer aufheben dürfen.

Nur Owner setzen eine Frist. Welche gilt, sehen alle.

## Eine Frist setzen

![Der Abschnitt Aufbewahrung in den Einstellungen eines Space, mit einer Frist für Channels und einer für Direktnachrichten](../../../../assets/screenshots/de/space/retention.webp)

1. Öffne die **Einstellungen** des Space und geh zu **Aufbewahrung**.
2. Wähle je eine Frist für **Nachrichten in Channels** und für **Direktnachrichten**: eine der vorgeschlagenen, **Andere Frist …** mit 1 bis 3.650 Tagen oder **Unbegrenzt aufbewahren**.
3. Wähle **Frist setzen**.
4. Sollen Nachrichten früher gelöscht werden als bisher, sagt Nacho, wie viele schon älter sind als die neue Frist. Prüfe die Zahl und wähle noch einmal **Frist setzen**.

## Ab wann eine Änderung gilt

| Änderung | Gilt |
| --- | --- |
| Die erste Frist oder eine kürzere | nach sieben Tagen |
| Eine längere Frist oder **Unbegrenzt aufbewahren** | sofort |

In den sieben Tagen gilt weiter, was vorher galt. Alle Owner erfahren es per E-Mail, und jeder von ihnen kann neben der Frist **Zurücknehmen** wählen. Setzt jemand in dieser Zeit noch eine andere kürzere Frist, beginnen die sieben Tage von vorn.

Danach sucht Nacho jede Stunde nach Nachrichten, die zu alt geworden sind. Was es gelöscht hat, kann niemand zurückholen.

## Was gelöscht wird

Es zählt, wann eine Nachricht gesendet wurde, nicht, wann sie bearbeitet wurde. Dass eine Nachricht angeheftet, gespeichert oder bestätigt ist oder Reaktionen hat, bewahrt sie nicht.

- Eine Nachricht geht mit ihrem Text, dem, was [vor dem Bearbeiten](../messages/write.md#einen-früheren-text-zurückholen) darin stand, ihren Dateien, Reaktionen, [Bestätigungen](../messages/priority.md) und Vorschauen von Links. Sie ist nicht mehr angeheftet, niemand hat sie noch unter den gespeicherten Nachrichten, in der Aktivität oder in Suchergebnissen, und ein Link zu ihr führt ins Leere.
- Antworten sind eigene Nachrichten und gehen nach ihrer eigenen Zeit. Solange ein Thread jüngere Antworten hat oder jemand eine geplant hat, bleibt an der Stelle seiner ersten Nachricht die Zeile **Nachricht gelöscht**.
- Hat jemand die Nachricht [weitergeleitet](../messages/forward.md), bleibt der eigene Kommentar, und statt der Nachricht steht dort **Das Original wurde gelöscht**.
- Auch der Eintrag eines [Anrufs](../messages/calls.md) geht nach seiner Zeit.
- Eine [geplante Nachricht](../messages/schedule.md) zählt von dem Moment an, in dem sie gesendet wird.
- Ein [Entwurf](../messages/write.md#entwürfe) ist noch keine Nachricht und bleibt. Nur der Entwurf einer Antwort geht, zusammen mit der ersten Nachricht seines Threads.

Channels, ihre Mitglieder und das [Audit-Protokoll](./audit-log.md) bleiben. Archivierte Channels sind nicht ausgenommen: Ihre Nachrichten gehen nach derselben Zeit.

## Ein Channel mit eigener Frist

Ein Channel kann seine Nachrichten kürzer oder länger aufbewahren als der Space, oder unbegrenzt.

1. Öffne das Menü des Channels, wähle **Einstellungen** und geh zu **Aufbewahrung**.
2. Wähle eine Frist unter **Nachrichten in diesem Channel**, oder „Wie der Space“, um die Ausnahme aufzuheben.
3. Wähle **Frist setzen**. Die sieben Tage gelten auch hier.

Channels aus einem [Import](./import.md) in einen Space mit Frist bewahren ihre Nachrichten zunächst unbegrenzt auf, weil diese oft Jahre alt sind. Sollen sie wie alle anderen gelöscht werden, wähle in jedem dieser Channels „Wie der Space“.

Private Channels, denen du nicht angehörst, stehen in den Einstellungen des Space unter den Fristen, im Abschnitt **Private Channels, zu denen du nicht gehörst**. Du siehst dort ihren Namen und ihre Frist und kannst sie mit **Ändern …** ändern, siehst aber nichts von dem, was in ihnen steht.

## Was alle sehen

Gibt es eine Frist, steht am Anfang einer Unterhaltung „Nachrichten werden nach 90 Tagen gelöscht.“, und wenn bald eine andere gilt, auch, ab welchem Tag. Bei einem Channel steht es außerdem in seinen Einstellungen. Die Frist für Direktnachrichten gilt auch in deinem Chat mit dir selbst. Ist schon etwas gelöscht, beginnt die Unterhaltung mit „Ältere Nachrichten wurden gelöscht.“

## Was noch eine Weile bleibt

- Dateien: Niemand kann sie mehr öffnen, aber sie bleiben noch 30 Tage im Speicher der Installation und zählen dort als **Nach dem Löschen aufbewahrt**.
- Backups: Sie können eine Nachricht nach dem Löschen noch bis zu 85 Tage enthalten, und eine Datei ebenso lange, nachdem sie aus dem Speicher entfernt ist. Die genaue Frist kennt, wer deine Installation betreibt.

Was den Space verlassen hat, kann Nacho nicht löschen: E-Mails über Nachrichten, [Exporte](./export-and-deletion.md#einen-space-exportieren), Dateien, die jemand heruntergeladen hat, und was [Bots](../integrations/bots.md) oder [verbundene Anwendungen](../integrations/ai-assistants.md) gelesen haben. In einem [geteilten Channel](../channels/shared-channels.md) wendet jeder Space seine eigene Frist an, und der andere Space behält seine Kopie, solange er will.

## Verwandte Seiten

- [Eine einzelne Nachricht löschen](../messages/write.md#eine-nachricht-ändern-oder-löschen)
- [Einstellungen eines Space](./settings.md)
- [Einen Channel verwalten](../channels/manage.md)
