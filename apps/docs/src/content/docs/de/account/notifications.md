---
title: Benachrichtigungen
description: Wann Nacho dich benachrichtigt, wie du jede Unterhaltung auf alle Nachrichten, nur Erwähnungen oder stumm stellst, dich über eigene Schlüsselwörter benachrichtigen lässt und Benachrichtigungen im Browser, per Web Push und per E-Mail einschaltest.
---

Zwei Einstellungen greifen ineinander: An jeder Unterhaltung wählst du, worüber du benachrichtigt wirst, und in deinem Profil, auf welchem Weg.

## Worüber du benachrichtigt wirst

Ohne dass du etwas änderst, benachrichtigt dich Nacho über

- jede Nachricht in einer Direktnachricht,
- Erwähnungen von dir, von einer deiner Gruppen, `@channel` und `@here` in Channels,
- Antworten in [Threads](../messages/threads.md), denen du folgst,
- Nachrichten mit einem [deiner Schlüsselwörter](#über-eigene-schlüsselwörter-benachrichtigt-werden),
- Anrufe in Direktnachrichten und
- [gespeicherte Nachrichten](../messages/saved.md), deren Erinnerung fällig ist.

Andere Nachrichten in Channels machen den Channel in der Seitenleiste nur fett.

## Eine Unterhaltung ändern

Klick auf die Glocke in der Kopfzeile der Unterhaltung.

![Das Menü der Glocke mit allen Nachrichten, nur Erwähnungen und nichts](../../../../assets/screenshots/de/account/notification-level.webp)

| Stufe | Wirkung |
| --- | --- |
| **Allen Nachrichten** | Jede neue Nachricht meldet sich, außer Antworten in Threads, denen du nicht folgst. Antworten, die auch an den Channel gingen, melden sich trotzdem. |
| **Nur Erwähnungen** | Nur Erwähnungen, deine Schlüsselwörter und Antworten in Threads, denen du folgst. |
| **Nichts (stumm)** | Gar keine Benachrichtigung, auch nicht bei Erwähnungen und Schlüsselwörtern. Nur eine Erinnerung, die du selbst gesetzt hast, kommt trotzdem. Die Unterhaltung zählt nicht als ungelesen; Erwähnungen zeigen weiter eine Zahl mit einem @. |

`/mute` und `/unmute` tun dasselbe aus dem Eingabefeld. Die Wahl gilt auf allen deinen Geräten.

## Über eigene Schlüsselwörter benachrichtigt werden

Du kannst dich benachrichtigen lassen, sobald eine Nachricht ein Wort enthält, das dir wichtig ist, etwa den Namen eines Kunden. Das können alle, auch Gäste. Deine Schlüsselwörter siehst nur du, nicht einmal die Owner des Space sehen sie.

1. Öffne das Menü hinter dem Namen des Space und wähle **Benachrichtigungen**.
2. Schreib unter **Deine Schlüsselwörter** in jede Zeile eines.
3. Wähle **Speichern**.

![Die Seite mit dem Feld für Schlüsselwörter und drei Schlüsselwörtern darin](../../../../assets/screenshots/de/account/keywords.webp)

Von da an wirst du über jede neue Nachricht mit einem davon benachrichtigt, in allen Unterhaltungen dieses Space, denen du angehörst, außer du hast sie stumm gestellt. Das gilt auch für Nachrichten von Bots und Webhooks und für Antworten in Threads, denen du nicht folgst. Die Benachrichtigung nennt das Wort, und in der Nachricht hebt Nacho es hervor.

![Eine Nachricht, in der das Wort „Rechnung“ hervorgehoben ist](../../../../assets/screenshots/de/account/keyword-match.webp)

- Es zählen nur ganze Wörter, groß oder klein geschrieben: „Release“ passt nicht zu „Releases“ oder „released“. Trag jede Form ein, von der du hören willst.
- Ein Schlüsselwort kann aus bis zu drei Wörtern bestehen, etwa „Release Notes“. In der Nachricht müssen sie aufeinander folgen.
- Ein Bindestrich trennt Wörter: „Go-live“ passt auch zu „go live“.
- Code, Adressen von Links, E-Mail-Adressen und Erwähnungen zählen nicht.
- Über deine eigenen Nachrichten wirst du nicht benachrichtigt, und auch nicht über ein Wort, das jemand erst beim Bearbeiten einer Nachricht ergänzt.

Je Space kannst du bis zu 20 Schlüsselwörter haben, jedes 2 bis 50 Zeichen lang.

## Auf welchem Weg

Öffne dein Profil und geh zu **Benachrichtigungen**.

![Die Schalter für Benachrichtigungen im Browser, Web Push, E-Mail und Ton](../../../../assets/screenshots/de/account/notifications.webp)

| Weg | Wann |
| --- | --- |
| **Im Browser** | Nacho ist in einem Tab offen, du siehst aber gerade woanders hin. |
| **Web Push** | Kein Tab ist offen. Funktioniert in jedem Browser, in dem du Benachrichtigungen erlaubt hast. |
| **E-Mail** | Etwas ist nach 15 Minuten noch ungelesen oder eine Erinnerung noch fällig, und du bist nicht in Nacho. Die E-Mail nennt, wo etwas wartet, nicht was geschrieben wurde. |
| **Ton abspielen** | Zusätzlich zu einer Benachrichtigung. Anfangs aus. |

Solange du auf Nacho schaust, erscheint keine Benachrichtigung; die Zahlen in der Seitenleiste genügen. Nur [eine Erinnerung, die du gesetzt hast](../messages/saved.md#dich-erinnern-lassen), zeigt sich dann oben im Fenster.

## Benachrichtigungen in einem Browser einschalten

1. Wähle **Erlauben** in der Leiste oben im Fenster oder **Benachrichtigungen erlauben** in deinem Profil unter **Dieser Browser**.
2. Bestätige die Frage des Browsers.

Wiederhole das in jedem Browser und auf jedem Gerät, das du benutzt.

Auf iPhone und iPad kommen Benachrichtigungen nur in der App auf dem Home-Bildschirm an: [Apps für Computer und Telefon](../start/apps.md#iphone-und-ipad). Die Desktop-App zeigt sie ohne Einrichtung; ob sie das darf, steht in den Einstellungen deines Systems.

## Es kommen keine Benachrichtigungen an

1. Ist die Unterhaltung stumm? Das sagt eine durchgestrichene Glocke in der Seitenleiste.
2. Steht in deinem Profil unter **Dieser Browser**, dass Benachrichtigungen erlaubt sind? Sind sie blockiert, erlaube sie in den Einstellungen des Browsers für die Adresse von Nacho.
3. Erlaubt dein Betriebssystem Benachrichtigungen des Browsers, und ist kein Fokus und kein „Nicht stören“ aktiv?
4. Ist ein anderes Fenster von Nacho im Vordergrund? Dann erscheint absichtlich nichts.
