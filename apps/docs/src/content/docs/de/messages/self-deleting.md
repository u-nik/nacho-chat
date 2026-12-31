---
title: Selbstlöschende Nachrichten
description: Wie du eine Nachricht sendest, die verdeckt ist, bis man sie öffnet, und kurz danach weg, wer sie lesen kann und wovor sie nicht schützt.
---

Ein Türcode oder ein vorläufiges Passwort soll nicht jahrelang in einer Unterhaltung stehen. Eine selbstlöschende Nachricht ist verdeckt, bis jemand sie öffnet. Von da an kann diese Person sie kurze Zeit lesen, dann ist sie weg.

Vorher muss ein Owner solche Nachrichten im Space [erlauben](../space/settings.md#selbstlöschende-nachrichten).

## Eine senden

![Das Menü neben dem Nachrichtenfeld mit den vier Zeiten, die eine Nachricht lesbar bleibt](../../../../assets/screenshots/de/messages/self-deleting.webp)

1. Öffne die Unterhaltung und wähle **Selbstlöschende Nachricht**, die Stoppuhr neben dem Feld.
2. Wähle, wie lange die Nachricht nach dem Öffnen lesbar ist: **1 Minute**, **10 Minuten**, **1 Stunde** oder **1 Tag**.
3. Schreib die Nachricht und sende sie. Solange eine Zeile über dem Feld sagt, dass sich die Nachricht selbst löscht, tut sie es.

Nach dem Senden schreibst du wieder gewöhnliche Nachrichten. **Als gewöhnliche Nachricht senden** im selben Menü nimmt die Wahl vorher zurück. Die Wahl gilt auf dem Gerät, auf dem du sie getroffen hast, und bis du dich abmeldest: Schreibst du auf einem anderen Gerät oder nach dem nächsten Anmelden weiter, triff sie noch einmal.

Das geht in Channels und Direktnachrichten, aber nicht in Threads, im Chat mit dir selbst oder nur mit Bots, in [geteilten Channels](../channels/shared-channels.md) und für [geplante Nachrichten](./schedule.md). Die Nachricht enthält nur Text, keine Dateien und keine Aufnahmen. Du kannst sie als [wichtig oder dringend](./priority.md) kennzeichnen.

## Eine lesen

![Eine verdeckte Nachricht, die sagt, wie lange sie nach dem Öffnen lesbar ist, mit dem Knopf zum Öffnen](../../../../assets/screenshots/de/messages/self-deleting-covered.webp)

Alle in der Unterhaltung sehen, wer die Nachricht gesendet hat und wann, aber nicht, was darin steht. Bevor du sie öffnest, steht dort, wie viel Zeit du haben wirst. Daran vorbeizuscrollen öffnet sie nicht.

1. Wähle **Öffnen**. Jetzt beginnt deine Zeit, und die Nachricht zeigt, wie viel davon noch übrig ist.
2. Ist sie vorbei, verschwindet der Text von selbst.

Die Zeit läuft weiter, wenn du die Seite neu lädst, eine andere Unterhaltung ansiehst oder das Gerät wechselst. **Wieder öffnen** zeigt den Text für den Rest der Zeit.

Öffnen kannst du die Nachricht, wenn du beim Senden schon zur Unterhaltung gehört hast, auch als Gast. Wer später dazukommt, sieht, dass es eine gab, und kann sie nicht öffnen. Auch Bots und [verbundene Anwendungen](../integrations/ai-assistants.md) können sie nicht öffnen.

Wirst du darin erwähnt, benachrichtigt dich Nacho. Statt des Textes steht in der Benachrichtigung **Selbstlöschende Nachricht**.

## Was du als Absender siehst

**Text zeigen** zeigt dir deine eigene Nachricht, solange es sie gibt. Darunter siehst du, wie viele der Personen, die sie öffnen können, es getan haben, aber nicht, wer. Diese Zahl sieht sonst niemand.

In einer Direktnachricht sagt das [Auge](../channels/direct-messages.md#sehen-wer-deine-nachricht-gesehen-hat) am Rand nur, dass die anderen die verdeckte Nachricht gesehen haben, nicht, dass sie sie geöffnet haben.

## Wann sie für alle weg ist

Die Nachricht wird für alle gelöscht, auch für dich,

- sobald alle, die sie öffnen können, es getan haben und ihre Zeit vorbei ist,
- spätestens sieben Tage nach dem Senden oder früher, wenn der Space eine kürzere [Frist für seine Nachrichten](../space/retention.md) hat.

Du kannst sie auch selbst früher löschen, ebenso alle, die [Nachrichten anderer löschen](./write.md#eine-nachricht-ändern-oder-löschen) dürfen. An ihrer Stelle bleibt die Zeile **Nachricht gelöscht**.

## Was damit nicht geht

- Du kannst sie nicht bearbeiten, beantworten, weiterleiten, anheften oder für später speichern. Reaktionen gehen.
- Du kannst nicht [um Bestätigung bitten](./priority.md#um-bestätigung-bitten). Stattdessen siehst du, wie viele sie geöffnet haben.
- Die Suche findet sie nicht, und zu Links darin gibt es keine Vorschau.
- [Schlüsselwörter](../account/notifications.md#über-eigene-schlüsselwörter-benachrichtigt-werden) lösen bei ihr keine Benachrichtigung aus.
- [Workflows](../integrations/workflows.md) starten nicht durch sie, und der [Export des Space](../space/export-and-deletion.md#einen-space-exportieren) enthält ihren Text nicht.

## Wovor sie nicht schützt

- Wer die Nachricht liest, kann sie kopieren, einen Screenshot oder ein Foto vom Bildschirm machen oder sie weitersagen.
- Backups der Installation können den Text bis zu 85 Tage nach dem Löschen enthalten. Den genauen Zeitraum kennt, wer eure Installation betreibt.

Sie hält eine Unterhaltung aufgeräumt. Verschlüsselung ist sie nicht: Was dauerhaft geheim bleiben muss, gehört in einen Passwortmanager, und ein Passwort, das du so verschickt hast, sollte geändert werden.
