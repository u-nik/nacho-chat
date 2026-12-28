---
title: Mitglieder und Rollen
description: Was Owner, Admins, Mitglieder und Gäste dürfen, wie du eigene Rollen anlegst und vergibst und worin sich Deaktivieren und Entfernen unterscheiden.
---

Öffne das Menü hinter dem Namen des Space und wähle **Mitglieder**.

![Die Liste der Mitglieder mit Name, E-Mail-Adresse, Status und Rolle](../../../../assets/screenshots/de/space/members.webp)

Die Liste zeigt alle im Space mit Rolle und Status. Unter **Rolle** grenzt du sie auf eine Rolle ein, zum Beispiel auf die Gäste. Die Bots des Space stehen nicht in der Liste: Wer sie [verwalten darf](../integrations/overview.md#wer-sie-einrichten-darf), findet sie unter **Integrationen**.

## Die festen Rollen

Diese vier hat jeder Space. Sie lassen sich weder umbenennen noch löschen.

| Rolle | Kurz gesagt |
| --- | --- |
| **Owner** | Alles, auch Export, Audit-Protokoll, Owner ernennen und den Space löschen. |
| **Admin** | Mitglieder, Einladungen, Channels, Einstellungen und Integrationen. Kann an Ownern nichts ändern und liest das Audit-Protokoll nicht. |
| **Mitglied** | Macht mit. Du legst fest, [was jedes Mitglied darf](#was-mitglieder-und-gäste-dürfen). |
| **Gast** | Sieht nur die Channels, die für ihn ausgewählt wurden: [Gäste](./guests.md). |

Die vollständige Tabelle steht unter [Rechte](../reference/permissions.md).

## Eigene Rollen

Für alles dazwischen kann ein Space eigene Rollen haben: für jemanden, der Werbung entfernt, oder jemanden, der sich nur um die Einladungen kümmert. Owner legen sie an, bis zu 50 je Space.

Öffne das Menü hinter dem Namen des Space und wähle **Rollen**.

![Die Liste der Rollen mit den vier festen, zwei des Space und der Zahl der Personen, die sie haben](../../../../assets/screenshots/de/space/roles.webp)

1. Wähle **Neue Rolle** und gib einen Namen ein. Alle im Space sehen ihn.
2. Wähle unter **Beginnen mit den Rechten von** eine Rolle, die dem nahekommt. Die neue ist eine Kopie: Was sich an der anderen später ändert, erreicht sie nicht.
3. Schalte ein, was die Rolle erlaubt. An jedem Schalter steht, was er eröffnet.
4. Wähle **Rolle anlegen** und [vergib sie](#eine-rolle-vergeben) in der Liste der Mitglieder.

![Die Seite einer Rolle mit Name, Beschreibung und den Schaltern für ihre Rechte](../../../../assets/screenshots/de/space/role.webp)

Jede Person hat genau eine Rolle. Was die nicht erlaubt, darf sie nicht, auch wenn alle Mitglieder es dürfen. Eine Rolle kann deshalb auch weniger erlauben als **Mitglied**.

Was nur Owner dürfen, steht unter jeder Rolle bei **Nur Owner**. Keine Rolle erlaubt es.

### Eine Rolle ändern, kopieren oder löschen

Wähle die Rolle in der Liste. Was du speicherst, gilt sofort für alle, die sie haben. Bevor jemand ein Recht verliert, sagt Nacho, wie viele Personen das betrifft.

**Duplizieren** beginnt eine neue Rolle mit denselben Rechten. Nach **Rolle löschen** sind die Personen, die sie hatten, einfache Mitglieder.

### Was Mitglieder und Gäste dürfen

Wähle in derselben Liste **Mitglied** oder **Gast**. Die Schalter dort gelten für alle mit dieser Rolle. Ändern können sie Owner und alle, deren Rolle **Space verwalten** erlaubt, soweit die eigene Rolle dasselbe erlaubt.

## Eine Rolle vergeben

1. Öffne das Menü mit den drei Punkten in der Zeile der Person.
2. Wähle unter **Rolle** die neue Rolle. Was du nicht vergeben darfst, ist gesperrt, mit dem Grund daneben.

Owner können jede Rolle vergeben. Admins können alle vergeben außer Owner und solchen, die mehr erlauben als ihre eigene, und keine Owner ändern. Dasselbe gilt für alle, deren Rolle **Mitglieder verwalten** erlaubt: Sie vergeben Rollen, die nicht mehr erlauben als ihre eigene, und ändern niemanden, dessen Rolle mehr erlaubt.

Owner und Admins können nicht direkt Gast werden: Gib ihnen zuerst eine andere Rolle.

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
