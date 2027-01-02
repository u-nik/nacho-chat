---
title: Geteilte Channels
description: Wie zwei Spaces derselben Installation in einem Channel zusammenarbeiten, wie du ihn teilst, annimmst und das Teilen beendest und was kopiert wird.
---

Zwei Teams mit je einem Space können sich einen Channel teilen. Alle bleiben in ihrem eigenen Space: Jeder Space hat seinen eigenen Channel, und was in einem geschrieben wird, erscheint im anderen. Das passt zu einer längeren Zusammenarbeit mit einer anderen Firma oder Abteilung. Für einzelne Personen von außen sind [Gäste](../space/guests.md) einfacher.

Beide Spaces müssen auf derselben Nacho-Installation liegen. Teilen, annehmen und beenden können Owner, Admins und alle, deren [Rolle](../space/members-and-roles.md#eigene-rollen) **Channels mit anderen Spaces teilen** erlaubt; mitmachen dann alle im Channel.

## Einen Channel teilen

![Der Abschnitt der Channel-Einstellungen, der einen Einladungslink für einen anderen Space erstellt](../../../../assets/screenshots/de/channels/share.webp)

1. Öffne das Menü des Channels, wähle **Einstellungen** und geh zu **Mit einem anderen Space teilen**.
2. Wähle **Einladungslink erstellen** und kopiere den Link. Er wird nur einmal angezeigt.
3. Schick ihn an jemanden im anderen Space, der dort Channels teilen darf, zum Beispiel einen Owner.

Der Link gilt einmal und 7 Tage lang. Der Haupt-Channel, archivierte und schon geteilte Channels und solche, in denen [nur bestimmte Personen schreiben dürfen](./manage.md#nur-bestimmte-personen-schreiben-lassen), lassen sich nicht teilen.

## Eine Einladung annehmen

1. Öffne den Link und melde dich an. Du siehst, welcher Space dich in welchen Channel einlädt.
2. Wähle **Dein Space** und fülle **Name in deinem Space** aus.
3. Wähle unter **Wer außer dir beitritt** die Personen aus. Gäste und Bots können nicht beitreten.
4. Wähle **Annehmen**.

Dein Space bekommt einen neuen privaten Channel. Er beginnt leer: Frühere Nachrichten werden nicht kopiert.

## So funktioniert es

- Kopiert werden Nachrichten, Antworten, Änderungen, Löschungen, Dateien und Reaktionen, in beide Richtungen.
- Nicht kopiert werden die Bitte um [Bestätigung](../messages/priority.md) einer Nachricht, angeheftete Nachrichten, die [Links](../messages/links.md) unter der Kopfzeile, Vorschauen von Links, wer einem Thread folgt, geplante Nachrichten, der [Status](../account/status.md) sowie Titel, Telefonnummer und Ortszeit einer Person, Reaktionen mit einem Emoji des Space, die Buttons von Workflows und ob jemand eine [Direktnachricht gesehen](./direct-messages.md#sehen-wer-deine-nachricht-gesehen-hat) hat.
- Eine [weitergeleitete Nachricht](../messages/forward.md) kommt mit dem an, was sie weiterleitet. Statt ihrer Herkunft steht dort **aus einem anderen Space**.
- Löscht jemand, der es darf, eine Nachricht des anderen Space, ist sie nur auf der eigenen Seite weg.
- Jeder Space löscht alte Nachrichten nach [seiner eigenen Frist](../space/retention.md). Was einer so löscht, bleibt im anderen.
- Personen des anderen Space erscheinen mit dem Namen ihres Space daneben. Du kannst sie erwähnen und ihnen zu zweit schreiben.
- `@channel` und `@here` erreichen die Personen in beiden Spaces. Gruppen erreichen nur den eigenen.
- Suche, Benachrichtigungen und Zähler arbeiten wie sonst in deinem eigenen Space.
- Ob `$$x^2$$` als Formel erscheint, [entscheidet jeder Space](../space/settings.md#formeln) für seine eigenen Mitglieder.
- Ein Emoji eines Space erscheint im anderen als sein Name, etwa `:nacho:`.
- [Anrufe](../messages/calls.md) und neue [selbstlöschende Nachrichten](../messages/self-deleting.md) sind in geteilten Channels nicht möglich.
- Im Space, der angenommen hat, fügt nur weitere Personen hinzu, wer Channels teilen darf.
- Solange ein Channel geteilt ist, lässt er sich nicht archivieren und wird weder Standard- noch Haupt-Channel, und alle in ihm dürfen schreiben.
- Was du schreibst, liegt auch im anderen Space. Bots, Exporte und [verbundene Anwendungen](../integrations/ai-assistants.md) seiner Mitglieder können es dort lesen, auch wenn dein eigener Space für Anwendungen geschlossen ist.

## Alle geteilten Channels sehen

Wer Channels teilen darf, findet sie zusammen mit offenen Einladungen im Menü des Space unter **Geteilte Channels**. Eine offene Einladung lässt sich dort mit **Zurückziehen** aufheben.

## Das Teilen beenden

Wähle **Teilen beenden** in den Einstellungen des Channels oder unter **Geteilte Channels**. Das kann, wer in einem der beiden Spaces Channels teilen darf. Jeder Space behält seinen Channel mit allem, was bis dahin gesagt wurde; danach wird nichts mehr kopiert.
