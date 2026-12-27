---
title: Automatisieren und verbinden
description: Welcher Weg zu deinem Vorhaben passt – Workflows, KI-Assistenten, Webhooks, Commands, Bots oder Event-Abonnements – und wer sie einrichten darf.
---

Nacho kann dir wiederkehrende Arbeit abnehmen und mit anderen Systemen Nachrichten austauschen. Dafür gibt es sechs Wege. Für das meiste reichen die ersten drei.

## Welcher Weg passt

| Du möchtest … | Nimm | Programmieren nötig |
| --- | --- | --- |
| Anträge in einem Formular aufnehmen, Freigaben einholen, neue Personen begrüßen, erinnern | [Workflow](./workflows.md) | nein |
| deinen eigenen KI-Assistenten Nachrichten finden, zusammenfassen oder beantworten lassen | [Verbundene Anwendung](./ai-assistants.md) | nein |
| einen Build-Server, eine Überwachung oder ein Skript in einen Channel schreiben lassen | [Webhook](./webhooks.md) | ein HTTP-Aufruf |
| mit `/rechnung 1042` etwas in eurem eigenen System nachschlagen | [Eigener Command](./custom-commands.md) | ja |
| ein Programm lesen, schreiben, hochladen oder Channels verwalten lassen | [Bot mit Token](./bots.md) | ja |
| dass euer System von selbst von neuen Nachrichten und Reaktionen erfährt | [Event-Abonnement](./event-subscriptions.md) | ja |

## Alles andere handelt als Bot

Eine verbundene Anwendung handelt als die Person, die sie verbunden hat. Alle anderen Wege handeln als Bot.

Ein Bot ist ein Mitglied des Space ohne Account. Was eine Integration schreibt, erscheint unter Name und Bild ihres Bots, mit einer Kennzeichnung als Bot. Du kannst einen Bot erwähnen, sein Profil ansehen und ihn zu Channels hinzufügen oder daraus entfernen.

Ein Bot sieht nur die Unterhaltungen, denen er angehört. In einem Channel zeigt **Mitglieder**, ob ein Bot dabei ist. Wer die Bots des Space verwaltet, kann dann über ihn mitlesen. Die Mitglieder des Space führen keine Bots auf: Alle Bots des Space stehen unter **Integrationen**.

![Die Seite Integrationen mit zwei Bots, der ID des Space und der Schaltfläche zum Anlegen eines Bots](../../../../assets/screenshots/de/integrations/overview.webp)

## Wer sie einrichten darf

Eine eigene Anwendung verbinden alle außer Gästen, sobald ein Owner den Space dafür geöffnet hat. Für alle anderen Wege: Owner und Admins. Ist in den [Einstellungen des Space](../space/settings.md) **Mitglieder dürfen Bots verwalten** eingeschaltet, dürfen es auch Mitglieder. Gäste dürfen es nie.

Für Webhooks und Workflows in einem Channel musst du dort außerdem Personen hinzufügen dürfen und, wo [nur bestimmte Personen schreiben dürfen](../channels/manage.md#nur-bestimmte-personen-schreiben-lassen), dazugehören.

Zum Benutzen braucht es kein eigenes Recht: Alle, die in einem Channel schreiben dürfen, außer Gästen, können dort seine Workflows starten und die Commands des Space ausführen. Ein Stichwort, eine Reaktion oder ein Beitritt startet einen Workflow auch bei Gästen.

## Wo du sie findest

- Bots, Commands und Event-Abonnements: Menü des Space → **Integrationen**
- Workflows: Menü des Space → **Workflows**
- Webhooks: Menü des Channels → **Webhooks**
- Deine verbundenen Anwendungen: dein Profil → **Verbundene Anwendungen**

## Adressen und Secrets schützen

Tokens, Secrets und Webhook-Adressen werden genau einmal angezeigt. Lege sie dort ab, wo euer System seine Passwörter aufbewahrt, nicht in einer Nachricht und nicht im Quelltext. Gerät etwas davon in falsche Hände, widerrufe oder ersetze es. Das alte gilt sofort nicht mehr.

:::note
Die Betreiber eurer Installation können alles ausschalten, was andere Systeme aufruft: eigene Commands, Event-Abonnements und Web-Requests von Workflows. Eure Einstellungen bleiben erhalten, und auf der Seite steht, dass gerade nichts läuft.
:::
