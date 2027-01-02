---
title: Apps für Computer und Telefon
description: Wie du Nacho als App installierst, aus dem Browser, auf dem Home-Bildschirm von iPhone oder Android-Telefon oder als Desktop-App für macOS, Windows und Linux.
---

Nacho läuft vollständig im Browser. Eine App gibt ihm ein eigenes Fenster und ein eigenes Icon, und auf dem iPhone ist sie der einzige Weg zu Benachrichtigungen.

| Du benutzt | Empfehlung |
| --- | --- |
| einen Computer | [Aus dem Browser installieren](#aus-dem-browser-installieren) oder die [Desktop-App](#desktop-app) |
| ein iPhone oder iPad | [Zum Home-Bildschirm hinzufügen](#iphone-und-ipad) |
| ein Android-Telefon | [Aus Chrome installieren](#android) |

Unterstützt sind die aktuellen Versionen von Chrome, Firefox, Safari und Edge, auf Telefonen Safari unter iOS und Chrome unter Android.

## Aus dem Browser installieren

Öffne in Chrome oder Edge das Account-Menü unten links und wähle **App installieren**. Der Eintrag erscheint nur, solange der Browser die Installation anbietet. Andere Browser haben einen eigenen Weg, Safari auf dem Mac zum Beispiel „Ablage → Zum Dock hinzufügen“.

Das Icon der installierten App zeigt, wie viele Direktnachrichten und Erwähnungen in all deinen Spaces ungelesen sind.

## iPhone und iPad

1. Öffne Nacho in Safari und melde dich an.
2. Tippe auf den Teilen-Knopf und wähle „Zum Home-Bildschirm“.
3. Öffne Nacho vom Home-Bildschirm.
4. Erlaube dort Benachrichtigungen: [Benachrichtigungen](../account/notifications.md#benachrichtigungen-in-einem-browser-einschalten).

Benachrichtigungen brauchen iOS oder iPadOS 16.4 oder neuer und kommen nur in der App auf dem Home-Bildschirm an, nicht im Tab von Safari.

## Android

Öffne Nacho in Chrome und wähle im Menü des Browsers „App installieren“ oder „Zum Startbildschirm hinzufügen“, oder **App installieren** im Account-Menü von Nacho.

## Desktop-App

Die Desktop-App für macOS, Windows und Linux läuft in der Menüleiste oder im Infobereich weiter, wenn du ihr Fenster schließt. Nachrichten kommen so auch ohne offenen Browser an.

1. Hol dir das Paket für dein System von den Administratoren deiner Installation oder, wo eines veröffentlicht ist, aus den [Releases auf GitHub](https://github.com/u-nik/nacho-chat/releases).
2. Starte die App und gib die Adresse deiner Installation ein, zum Beispiel `chat.example.com`.
3. Wähle „Anmelden“. Dein Browser öffnet sich, und du meldest dich dort an.
4. Bestätige im Browser **In der App anmelden**. Die App übernimmt.

:::note
Die Pakete sind noch nicht signiert. macOS und Windows warnen deshalb beim ersten Start.
:::

Gut zu wissen:

- Die App kann sich mehrere Installationen merken und zeigt immer eine.
- „Bei der Anmeldung starten“ im Menü der App lässt sie mit deinem Computer starten, ohne ihr Fenster zu zeigen.
- Links, die mit `nacho://` beginnen, öffnen sich in der App.
- Unter macOS kannst du in der App auch [anrufen](../messages/calls.md), [Clips aufnehmen](../messages/clips.md) und [deinen Bildschirm teilen](#den-bildschirm-unter-macos-teilen). Unter Windows und Linux nimmst du dafür den Browser; abspielen lassen sich Clips überall in der App.

### Mikrofon und Kamera unter macOS

Wenn du zum ersten Mal einen Clip aufnimmst oder an einem Anruf teilnimmst, fragt die App „Darf chat.example.com Mikrofon und Kamera verwenden?“, mit der Adresse deiner Installation. Nach „Erlauben“ fragt auch macOS, einmal für das Mikrofon und einmal für die Kamera. Die App merkt sich deine Erlaubnis, bis du die Installation aus ihr entfernst. macOS fragt nach einem Update der App unter Umständen noch einmal.

- Nach „Nicht erlauben“ wird nichts aufgenommen, und in einem Anruf hörst du nur zu. Beim nächsten Versuch fragt die App wieder.
- Gibt macOS der App keinen Zugriff, schalte Nacho in den Systemeinstellungen unter „Datenschutz & Sicherheit“ ein, in „Mikrofon“ und in „Kamera“.
- Schließt du das Fenster, verlässt du einen Anruf, und eine Aufnahme endet. Was bis dahin aufgenommen ist, wartet am Eingabefeld. Minimierst du das Fenster, läuft der Anruf weiter.
- Fehlen unter macOS die Knöpfe zum Aufnehmen und der Hörer, stammt deine App oder deine Installation aus der Zeit, bevor das ging. [Aktualisiere](#updates) zuerst die App.

### Den Bildschirm unter macOS teilen

Ab macOS 15 teilst du deinen Bildschirm in der App wie im Browser, [in einem Anruf](../messages/calls.md#während-des-anrufs) und [ohne Anruf](../messages/calls.md#den-bildschirm-ohne-anruf-teilen). macOS fragt jedes Mal, welches Fenster oder welchen Bildschirm die anderen sehen dürfen. Vorher musst du nichts erlauben.

- Brichst du ab, wird nichts geteilt. Beim nächsten Klick fragt macOS wieder.
- Die anderen sehen deinen Bildschirm ohne seinen Ton. Soll auch Ton dabei sein, nimm einen Browser, der das kann.
- Schließt du das Fenster der App, endet das Teilen. Minimierst du es, geht das Teilen weiter.
- Ist der Hörer da, aber der Knopf zum Teilen fehlt, ist dein macOS älter als Version 15, oder deine App oder deine Installation stammt aus der Zeit, bevor das ging. [Aktualisiere](#updates) zuerst die App, oder nimm den Browser. Die Bildschirme der anderen kannst du trotzdem ansehen. [Fehlt auch der Hörer](../messages/calls.md#wenn-etwas-nicht-funktioniert), gibt es in dieser Unterhaltung keine Anrufe.

### Updates

Die Desktop-App sucht selbst nach einer neuen Version, kurz nach dem Start und einige Male am Tag. „Nach Updates suchen …“ im Menü der App und im Menü ihres Icons in der Menüleiste oder im Infobereich sucht sofort.

- Unter macOS, unter Windows nach der Installation mit dem Setup-Programm und als AppImage unter Linux lädt die App die neue Version im Hintergrund und fragt dann „Nacho jetzt neu starten, um zu aktualisieren?“. „Jetzt neu starten“ installiert sie, und du bleibst angemeldet. Mit „Später“ arbeitest du weiter: Der Eintrag im Menü heißt dann „Neu starten und auf … aktualisieren“, und die App fragt nach ihrem nächsten Start wieder.
- Solange das Fenster der App geschlossen ist oder hinter anderen Fenstern liegt, sagt dir eine Benachrichtigung, dass die neue Version bereit ist. Die App fragt, sobald du zum Fenster zurückkommst, und startet nie von selbst neu.
- Aus einem `.msi`-, `.deb`- oder `.rpm`-Paket installiert, aktualisiert sich die App nicht selbst. Sie sagt dir, dass eine neue Version verfügbar ist, und öffnet die Seite mit den Paketen. Auf einem Computer, den deine Organisation verwaltet, installieren die Administratoren die neue Version.

Die App fragt GitHub nach neuen Versionen, nicht deine Installation, und schickt nichts über dich mit.

Fehlt „Nach Updates suchen …“ im Menü, stammt deine App aus der Zeit, bevor sie sich selbst aktualisieren konnte. Installiere einmal das aktuelle Paket darüber.

#### Vorabversionen

Mit „Vorabversionen erhalten“ im Menü der App bekommst du neue Versionen vor allen anderen. Sie können Fehler enthalten und helfen, diese vor dem Release zu finden.

1. Wähle „Vorabversionen erhalten“, unter macOS im Menü „Nacho“, unter Windows und Linux in „Datei“.
2. Bestätige mit „Einschalten“. Die App sucht sofort nach einer neuen Version.

Von da an nimmt die App die neueste Version, die ihr angeboten wird, ob Vorabversion oder Release, und fragt wie immer, bevor sie neu startet. Eine Vorabversion erkennst du an einem Zusatz wie „-rc“ in ihrer Version.

- Zu einer älteren Version führt kein Weg zurück. Schaltest du den Eintrag aus, wird eine Vorabversion verworfen, die noch nicht installiert ist. Läuft deine App schon mit einer, bleibt sie dabei, bis ein Release mit einer höheren Version erscheint.
- Die App meldet Fehler nicht von selbst. Geht etwas schief, schreib es in die [Issues auf GitHub](https://github.com/u-nik/nacho-chat/issues).
- Eine App aus einem `.msi`-, `.deb`- oder `.rpm`-Paket bekommt nur Releases und hat den Eintrag nicht.
