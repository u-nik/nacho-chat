---
title: Slash-Commands
description: Alle eingebauten Commands von /join bis /help, wie du sie ausführst und wie eigene Commands deines Space dazukommen.
---

Ein Command ist eine Abkürzung, die du tippst, statt zu klicken. Er beginnt mit einem Schrägstrich am Anfang der Nachricht.

![Die Liste der Commands, die sich nach dem Schrägstrich öffnet](../../../../assets/screenshots/de/messages/slash-commands.webp)

## Einen Command ausführen

1. Tippe `/` in das Eingabefeld. Eine Liste aller Commands öffnet sich.
2. Tippe weiter, um die Liste einzuengen, wähle einen Command mit den Pfeiltasten und drück <kbd>Enter</kbd> oder <kbd>Tab</kbd>.
3. Ergänze, was der Command braucht, etwa einen Namen, und drück <kbd>Enter</kbd>. Bei `/pause` bietet eine zweite Liste die Zeiten an.

Ein Command wird nie als Nachricht gesendet. Bei einem Tippfehler steht ein Hinweis am Eingabefeld. Antworten mit dem Zusatz **Nur du siehst das.** sind nur für dich und nach dem Neuladen weg.

Soll ein Text mit einem Schrägstrich beginnen, tippe zwei: `//etc/hosts` sendet `/etc/hosts`.

## Eingebaute Commands

| Command | Wirkung |
| --- | --- |
| `/join #channel` | Einem öffentlichen Channel beitreten |
| `/leave` | Diese Unterhaltung verlassen |
| `/invite @mitglied` | Jemanden zu dieser Unterhaltung hinzufügen |
| `/remove @mitglied` | Jemanden aus dieser Unterhaltung entfernen |
| `/topic text` | Das Thema des Channels setzen; ohne Text leeren |
| `/rename name` | Den Channel umbenennen |
| `/archive` | Den Channel archivieren |
| `/dm @mitglied [text]` | Eine Direktnachricht mit einer oder mehreren Personen öffnen und den Text, falls vorhanden, gleich senden |
| `/mute`, `/unmute` | Benachrichtigungen dieser Unterhaltung ausschalten oder auf den Standard zurücksetzen |
| `/away`, `/active` | Dich als [abwesend oder als anwesend](../account/status.md#dich-als-abwesend-zeigen) zeigen |
| `/status [emoji] [text]` | [Einen Status setzen](../account/status.md#einen-status-setzen), ohne Ende, etwa `/status 🌴 Im Urlaub`; `/status clear` entfernt ihn |
| `/pause zeit` | [Deine Benachrichtigungen pausieren](../account/notifications.md#benachrichtigungen-pausieren), für `30m`, `1h` oder `2h`, bis `morgen` oder `montag` um 9:00 Uhr oder bis zu einer Zeit wie `17:30` |
| `/resume` | Die Pause beenden; außerhalb deiner Arbeitszeit trotzdem benachrichtigen |
| `/who` | Zeigen, wer zu dieser Unterhaltung gehört |
| `/search begriff` | Nach dem Begriff suchen |
| `/me text` | Sagen, was du gerade tust: „*Anna ist unterwegs*“ |
| `/shrug [text]` | Den Text mit ¯\\\_(ツ)\_/¯ am Ende senden |
| `/help` | Alle Commands zeigen |

Ein Command kann nur, was du ohnehin darfst. `/archive` zum Beispiel funktioniert nur für Personen, die den Channel archivieren dürfen.

## Commands deines Space

Owner, Admins und alle, deren [Rolle](../space/members-and-roles.md#eigene-rollen) **Integrationen verwalten** erlaubt, können Commands hinzufügen, die ein anderes System aufrufen, etwa `/ticket` oder `/deploy`. Sie stehen in derselben Liste, zusammen mit dem Bot, der antwortet. Wie du sie einrichtest: [Eigene Commands](../integrations/custom-commands.md). Gäste können nur die eingebauten verwenden.
