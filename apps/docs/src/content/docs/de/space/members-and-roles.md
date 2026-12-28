---
title: Mitglieder und Rollen
description: Was Owner, Admins, Mitglieder und Gäste dürfen, wie du eine Rolle änderst und worin sich Deaktivieren und Entfernen unterscheiden.
---

Öffne das Menü hinter dem Namen des Space und wähle **Mitglieder**.

![Die Liste der Mitglieder mit Name, E-Mail-Adresse, Status und Rolle](../../../../assets/screenshots/de/space/members.webp)

Die Liste zeigt alle im Space mit Rolle und Status. Mit **Nur Gäste** siehst du nur die Personen von außen. Die Bots des Space stehen nicht in der Liste: Wer sie [verwalten darf](../integrations/overview.md#wer-sie-einrichten-darf), findet sie unter **Integrationen**.

## Die vier Rollen

| Rolle | Kurz gesagt |
| --- | --- |
| **Owner** | Alles, auch Export, Audit-Protokoll, Owner ernennen und den Space löschen. |
| **Admin** | Mitglieder, Einladungen, Channels, Einstellungen und Integrationen. Kann an Ownern nichts ändern. |
| **Mitglied** | Macht mit; darf mehr, wenn die [Einstellungen](./settings.md) es erlauben. |
| **Gast** | Sieht nur die Channels, die für ihn ausgewählt wurden: [Gäste](./guests.md). |

Die vollständige Tabelle steht unter [Rechte](../reference/permissions.md).

## Eine Rolle ändern

1. Öffne das Menü mit den drei Punkten in der Zeile der Person.
2. Wähle unter **Rolle** die neue Rolle.

Owner können jede Rolle vergeben. Admins können alle Rollen außer Owner vergeben und keine Owner ändern. Nur ein Mitglied kann Gast werden: Mach einen Owner oder Admin zuerst zum Mitglied.

- Wird ein Mitglied zum Gast, verlässt es den Haupt-Channel und alle Gruppen und behält seine anderen Channels.
- Wird ein Gast zum Mitglied, tritt er den Standard-Channels bei.

## Mehrere Owner

Jeder Space sollte mindestens zwei Owner haben, falls einer krank wird oder geht. Owner sind gleichberechtigt und können einander die Rolle auch nehmen. Wird jemand Owner, verliert die Rolle oder wird deaktiviert, erfahren es alle Owner per E-Mail.

Der letzte Owner kann die Rolle weder abgeben noch gehen.

## Jemanden deaktivieren oder entfernen

| | Deaktivieren | Entfernen |
| --- | --- | --- |
| Zugang | endet sofort | endet sofort |
| Nachrichten und Dateien | bleiben | bleiben |
| Channels und Gruppen | bleiben für später erhalten | gehen verloren |
| Zurückkommen | **Wieder aktivieren** im Menü der Person | eine neue Einladung, mit der Rolle, die sie nennt |
| Passt für | eine lange Abwesenheit, einen Gast, der wiederkommen kann | jemanden, der das Team verlassen hat |

Beides steht im Menü der Person: **Deaktivieren** und **Aus dem Space entfernen**. Vor dem Bestätigen sagt Nacho, wie viele private Channels damit ihr letztes Mitglied verlieren. Wird eine Person entfernt, werden solche Channels gelöscht. Hat die Person Einladungen erstellt, die noch offen sind, kannst du sie im selben Schritt zurückziehen.

## Was Mitglieder voneinander sehen

Name, Bild, Rolle, Status und E-Mail-Adresse, und auf der [Profilkarte](../account/profile-card.md) auch Titel, Telefonnummer und Ortszeit einer Person. Ein Klick auf einen Namen oder ein Bild öffnet sie. Gäste sehen nur die Personen in ihren Channels und keine E-Mail-Adressen oder Telefonnummern.

## Verwandte Seiten

- [Leute einladen](./invitations.md)
- [Kollegen über eure Domain beitreten lassen](./domains.md)
- [Gruppen](./groups.md) sprechen mehrere Personen mit einem Namen an.
