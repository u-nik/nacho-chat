---
title: Einen KI-Assistenten verbinden
description: Wie du Claude, ChatGPT oder eine andere Anwendung in Nacho als du lesen und schreiben lässt, was sie sieht, was andere davon merken und wie du das beendest.
---

Du kannst einen KI-Assistenten, den du schon benutzt, mit Nacho verbinden. Dann fragst du ihn dort, was du verpasst hast, lässt ihn eine Entscheidung suchen oder einen Thread zusammenfassen und, wenn du es erlaubst, für dich antworten. Nacho nennt das eine verbundene Anwendung. Es geht mit jeder Anwendung, die das Model Context Protocol (MCP) beherrscht.

Eine verbundene Anwendung handelt als du. Sie sieht, was du siehst, und tut, was du darfst, in den Spaces, die du für sie wählst, und nicht mehr.

:::caution
Wer die Anwendung anbietet, erhält alles, was sie liest, auch private Channels und Direktnachrichten. Das betrifft auch, was andere geschrieben haben. Verbinde nur Anwendungen, die dein Team dafür verwenden darf.
:::

## Was du brauchst

- Ein Owner hat den [Space für Anwendungen geöffnet](#einen-space-für-anwendungen-öffnen).
- Du bist dort Mitglied, Admin oder Owner. Gäste können keine Anwendungen verbinden.

## Eine Anwendung verbinden

1. Öffne dein Profil und geh zu **Verbundene Anwendungen**.
2. Kopiere die **Adresse für Anwendungen** mit **Kopieren**. Sie endet auf `/mcp` und ist für alle deine Spaces dieselbe.
3. Trage die Adresse in der Anwendung ein: [Wohin die Adresse gehört](#wohin-die-adresse-gehört).
4. Die Anwendung öffnet Nacho in deinem Browser. Melde dich an, wenn du danach gefragt wirst. Hast du kein Passwort und liegt deine Anmeldung mehr als zehn Minuten zurück, wähle **Anmelden** und melde dich noch einmal an; erst dann zeigt die Seite deine Spaces.
5. Prüfe **Die Anwendung kommt von** und **Dein Browser geht zurück zu**. Beides muss zu der Anwendung gehören, in der du begonnen hast. Ihr Name beweist nichts.
   - Bei einem Programm, das sich von deinem eigenen Computer aus verbindet, etwa Claude Code, geht dein Browser zurück zu „Einem Programm auf diesem Gerät“. Jedes Programm dort könnte fragen; erlaube es also nur, wenn du das eben selbst begonnen hast.
6. Wähle die **Spaces, die sie erreicht**.
7. Schalte **Darf auch schreiben** nur ein, wenn sie für dich schreiben soll.
8. Wähle **Erlauben**. Liegt deine Anmeldung mehr als zehn Minuten zurück, gibst du vorher dein Passwort ein.

![Die Seite, auf der Nacho fragt, ob eine Anwendung als du handeln darf, mit der Wahl der Spaces und dem Schalter zum Schreiben](../../../../assets/screenshots/de/integrations/assistant-ask.webp)

:::caution
Erlaube eine Anwendung nur, wenn du das Verbinden eben selbst begonnen hast. Öffnet sich die Seite von allein oder hinter einem Link, den dir jemand geschickt hat, wähle **Nicht erlauben**.
:::

### Wohin die Adresse gehört

So ist es im Dezember 2026; die Anbieter ändern ihre Menüs.

| Anwendung | Wo du die Adresse einträgst |
| --- | --- |
| Claude im Web, auf dem Computer und auf dem Telefon | Settings → Connectors → „Add custom connector“. In einem Team- oder Enterprise-Tarif fügt sie zuerst ein Owner des Tarifs hinzu, danach verbindet sich jede Person selbst. |
| Claude Code | `claude mcp add --transport http nacho https://chat.example.com/mcp`, danach in Claude Code `/mcp` zum Anmelden |
| ChatGPT | Plugins → „+“ → „Add custom MCP server“, mit OAuth und dem Client ID Metadata Document (CIMD) |
| Eine andere | Dort, wo sie die Adresse eines entfernten MCP-Servers annimmt |

Claude und ChatGPT rufen deine Installation von den Servern ihres Anbieters aus auf. Das geht nur, wenn die Installation aus dem Internet erreichbar ist. Claude Code ruft sie von deinem eigenen Computer aus auf.

## Was sie kann

| Immer | Nur mit **Darf auch schreiben** |
| --- | --- |
| deine Spaces, Channels und Direktnachrichten auflisten | Nachrichten und Antworten senden |
| zeigen, was ungelesen ist, ohne es als gelesen zu markieren | deine Nachrichten bearbeiten |
| Channels, Threads und Direktnachrichten lesen | Nachrichten planen |
| Nachrichten durchsuchen | Reaktionen hinzufügen und entfernen |
| Mitglieder nach Namen finden, ohne ihre E-Mail-Adresse | Direktnachrichten öffnen |

Von einer Datei sieht sie Name und Art, nicht den Inhalt, und von einer [selbstlöschenden Nachricht](../messages/self-deleting.md) nur, dass es sie gibt. Sie kann keine Nachrichten löschen, keine Dateien hochladen, keine Channels anlegen, nicht ändern, wer dazugehört, an keinen Anrufen teilnehmen und weder Einstellungen noch deinen Account ändern. `@channel` und `@here` schreibt sie nie, auch wenn du es darfst.

Was du fragst, liegt bei dir, zum Beispiel:

- „Was habe ich seit gestern in Nacho verpasst? Erwähnungen zuerst.“
- „Sieh in Nacho nach, wann wir uns auf den Termin für den Start geeinigt haben, und gib mir den Link zur Nachricht.“
- „Antworte Clara im Thread, dass ich es mir heute Nachmittag ansehe.“

## Was andere sehen

Eine Nachricht, die sie für dich sendet oder bearbeitet, trägt für alle neben deinem Namen „via“ und den Namen der Anwendung. Die Kennzeichnung bleibt, wenn du die Verbindung beendest. Reaktionen tragen keine.

![Eine Nachricht von Anna Berger mit der Kennzeichnung via Assistent neben ihrem Namen](../../../../assets/screenshots/de/integrations/assistant-via.webp)

Sonst ist es deine Nachricht: Sie benachrichtigt andere, und du kannst sie bearbeiten und löschen. Hat die Anwendung eine schlecht bearbeitet, [hol den früheren Text zurück](../messages/write.md#einen-früheren-text-zurückholen); sie selbst kann ihn nicht sehen. Nur neue Links darin bekommen keine Vorschau.

Eine Anwendung lässt dich nie als online erscheinen. Dass eine Anwendung mitliest, sieht niemand. Wer welche verbunden hat, findet nur, wer das [Audit-Protokoll](../space/audit-log.md) lesen darf.

## Verbindungen ansehen und beenden

In deinem Profil steht unter **Verbundene Anwendungen**, was jede darf, welche Spaces sie erreicht, wann sie zuletzt genutzt wurde und wann sie endet.

![Die verbundenen Anwendungen im Profil, mit der Adresse zum Kopieren und einer Anwendung, die lesen und schreiben darf](../../../../assets/screenshots/de/integrations/assistant-connected.webp)

Mit **Trennen** beendest du eine. Ab sofort erhält sie nichts mehr von Nacho. Was sie gelesen hat, bleibt bei dem, der sie anbietet. Was sie für dich geplant hat, geht trotzdem noch heraus: Sieh in jedem Space, den sie erreicht hat, in der Seitenleiste unter **Entwürfe und Geplantes** nach und lösche, was du nicht willst.

Eine Verbindung endet außerdem

- nach 30 Tagen ohne Nutzung und auf jeden Fall nach 90 Tagen,
- wenn du ein Passwort festlegst, änderst oder zurücksetzt,
- wenn du den Anbieter trennst, über den du beim Erlauben angemeldet warst,
- wenn die Administratoren deiner Installation deine Sitzungen beenden oder dieser Anbieter meldet, dass alle deine Anmeldungen beendet sind und nicht nur eine,
- wenn die Anwendung ihren Zugriff zurückgibt oder Nacho vermutet, dass ihn noch jemand anderes hat, und
- wenn du deinen Account löschst.

Verlässt du einen Space, erreicht die Anwendung ihn nicht mehr. Kommst du zurück, verbinde sie noch einmal, um sie dort zu erlauben. Das Abmelden im Browser oder bei dem Anbieter, über den du dich anmeldest, beendet eine Verbindung nicht.

Du kannst bis zu 50 Verbindungen haben. Verbindest du dieselbe Anwendung noch einmal, etwa auf einem zweiten Computer, entsteht eine weitere.

## Einen Space für Anwendungen öffnen

Das können nur Owner.

1. Öffne das Menü hinter dem Namen des Space und wähle **Einstellungen**.
2. Geh zu **Verbundene Anwendungen** und schalte **Diesen Space für Anwendungen öffnen** ein.
3. Wähle **Speichern**.

![Der Abschnitt Verbundene Anwendungen in den Einstellungen eines Space](../../../../assets/screenshots/de/space/applications.webp)

Von da an kann jedes Mitglied eine Anwendung seiner Wahl lesen lassen, was es dort selbst lesen kann. Vereinbart im Team, welche erlaubt sind, und sagt es allen, auch Personen aus anderen Spaces in [geteilten Channels](../channels/shared-channels.md).

Schaltest du es wieder aus, erreicht keine Anwendung den Space mehr, auch keine schon verbundene. Die Verbindungen bleiben aber bestehen: Öffnest du den Space wieder, funktionieren sie dort wieder. Die Verbindung eines einzelnen Mitglieds kannst du nicht beenden; bitte es, sie zu trennen, oder schließe den Space. Deaktivierst oder entfernst du das Mitglied, erreicht auch seine Anwendung den Space nicht mehr. Das [Audit-Protokoll](../space/audit-log.md) zeigt, wer welche Anwendung verbunden hat und wann das endete.

## Bleib vorsichtig

Ein Assistent liest, was andere schreiben, und eine Nachricht kann Anweisungen enthalten, die für ihn gedacht sind. Dann tut er vielleicht etwas, worum du ihn nicht gebeten hast. Nacho begrenzt die Folgen auf die Spaces und Rechte, die du gewählt hast, ausschließen kann es das nicht.

- Lass **Darf auch schreiben** aus, wenn die Anwendung nur lesen muss.
- Lass die Anwendung nachfragen, bevor sie etwas sendet, wenn sie das anbietet.
- Lies, was sie für dich geschrieben hat; du kannst es jederzeit bearbeiten oder löschen.

## Wenn es nicht klappt

| Was du siehst | Was hilft |
| --- | --- |
| „Die Anwendung ließ sich nicht prüfen.“ | Versuche es später noch einmal. Bleibt es dabei, frag den Administrator deiner Installation: Vielleicht ist die Anwendung dort unbekannt oder ihr Anbieter nicht erreichbar. |
| Ein Space lässt sich nicht wählen | Er ist für Anwendungen geschlossen, oder du bist dort Gast. Der Grund steht daneben. |
| Die Anwendung will sich immer wieder neu anmelden | Ihr Zugriff ist beendet. Verbinde sie noch einmal. |
| Die Anwendung erreicht die Adresse nicht | Vielleicht ist die Installation nicht aus dem Internet erreichbar. Frag ihren Administrator. |
| **Verbundene Anwendungen** fehlt in deinem Profil | Die Installation hat sie ausgeschaltet. |

## Verwandte Seiten

- [Automatisieren und verbinden](./overview.md)
- [Einstellungen eines Space](../space/settings.md#verbundene-anwendungen)
- [Anmeldung und Sicherheit](../account/security.md)
- [Bots und die API](./bots.md), für Programme, die als Bot statt als Person handeln
