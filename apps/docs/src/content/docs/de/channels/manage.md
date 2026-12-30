---
title: Einen Channel verwalten
description: Wie du einen Channel umbenennst, Personen hinzufügst und entfernst, nur bestimmte Personen schreiben lässt, ihn privat, zum Standard- oder Haupt-Channel machst, archivierst und löschst.
---

Alles zu einem Channel liegt hinter den drei Punkten in seiner Kopfzeile.

![Das Menü eines Channels mit Einstellungen, Mitgliedern, Link hinzufügen, Webhooks, Workflows, Verschieben in eine Gruppe, Verlassen und Löschen](../../../../assets/screenshots/de/channels/menu.webp)

Was du nicht ändern darfst, ist gesperrt, und der Grund steht daneben.

## Wer was darf

| Aktion | Owner und Admins | Mitglieder |
| --- | --- | --- |
| Thema und Beschreibung ändern | ja | in Channels, denen sie angehören |
| Umbenennen | ja | wer ihn angelegt hat |
| Privat machen | in Channels, denen sie angehören | wer ihn angelegt hat |
| Festlegen, wer schreiben darf | in Channels, denen sie angehören | wer ihn angelegt hat, solange er ihm angehört |
| Personen hinzufügen | ja | in Channels, denen sie angehören, außer Gäste |
| Personen entfernen | ja | nein |
| Standard- und Haupt-Channel festlegen | ja | nein |
| Archivieren, zurückholen, löschen | ja | nein |
| Festlegen, nach wie vielen Tagen Nachrichten gelöscht werden | nur Owner | nein |

Eine [Rolle des Space](../space/members-and-roles.md#eigene-rollen) mit **Channels verwalten** darf hier, was Admins dürfen. Um Gäste hinzuzufügen, braucht sie zusätzlich **Gäste verwalten**.

Diese Rechte gelten für Channels, die eine Person sehen kann. Ein privater Channel ist auch für Owner und Admins verschlossen, die ihm nicht angehören.

## Die Einstellungen ändern

Öffne das Menü und wähle **Einstellungen**, **Mitglieder**, **Webhooks** oder **Workflows**. Alle vier öffnen denselben Dialog, jeder an seinem Tab. Name, Thema und Beschreibung stehen unter **Info**.

![Der Dialog eines Channels unter Info, mit den Knöpfen für den Favoriten, Benachrichtigungen und einen Anruf, den Tabs und den Feldern für Name, Thema und Beschreibung](../../../../assets/screenshots/de/channels/info.webp)

Unter **Einstellungen** legst du fest, wer den Channel sieht, wer darin schreiben darf und wie lange er seine Nachrichten behält.

![Der Dialog eines Channels unter Einstellungen, mit seinen Eigenschaften](../../../../assets/screenshots/de/channels/settings.webp)

Ändere, was du brauchst, und wähle **Speichern**. Das speichert **Info** und **Einstellungen** zusammen, und beim Wechsel zwischen den Tabs geht nichts verloren, was du eingegeben hast. Links in den Channel gelten auch nach dem Umbenennen weiter.

Gehörst du dem Channel an, markierst du ihn dort auch als [Favoriten](./sidebar.md#favoriten-markieren), wählst, [worüber er dich benachrichtigt](../account/notifications.md#eine-unterhaltung-ändern), und [startest einen Anruf](../messages/calls.md): Die Knöpfe stehen über den Tabs.

## Personen hinzufügen und entfernen

1. Öffne das Menü und wähle **Mitglieder**.
2. Wähle **Hinzufügen**, markiere Personen oder ganze [Gruppen](../space/groups.md) und bestätige.

Wer dazukommt, sieht den ganzen Verlauf. Um jemanden herauszunehmen, wähle in der Zeile der Person **Entfernen**. Einem öffentlichen Channel kann sie wieder beitreten.

`/invite @mitglied` und `/remove @mitglied` tun dasselbe aus dem Eingabefeld. Gäste hinzufügen können Owner, Admins und alle, deren Rolle **Gäste verwalten** erlaubt, und nie zum Haupt-Channel.

## Nur bestimmte Personen schreiben lassen

In einem Channel für Ankündigungen schreiben wenige, und alle lesen. So geht Wichtiges nicht zwischen Antworten unter.

1. Öffne das Menü, wähle **Einstellungen** und schalte **Nur bestimmte Personen dürfen schreiben** ein.
2. Wähle unter **Wer schreiben darf** **Personen hinzufügen**, markiere Mitglieder des Channels und bestätige mit **Hinzufügen**. Auch Gäste und Bots sind möglich.
3. Schalte **Alle dürfen in Threads antworten** aus, wenn Rückfragen woanders hingehören.
4. Wähle **Speichern**.

![Die Einstellungen eines Channels, in dem nur bestimmte Personen schreiben, mit dem Schalter für Antworten in Threads und der Liste, wer schreiben darf](../../../../assets/screenshots/de/channels/posting.webp)

Wer dem Channel angehört und Owner oder Admin ist oder eine Rolle mit **Channels verwalten** hat, darf immer schreiben. Wen du hinzufügst oder entfernst, gilt sofort, ohne zu speichern, und bleibt vermerkt, auch wenn wieder alle schreiben dürfen. Wer den Channel verlässt, steht danach nicht mehr in der Liste.

Alle anderen lesen, reagieren, [bestätigen Nachrichten](../messages/priority.md), folgen Threads und ändern oder löschen, was sie früher geschrieben haben. Statt des Eingabefelds sehen sie, wer schreiben darf:

![Ein Channel, in dem statt des Eingabefelds steht, dass nur bestimmte Personen schreiben können](../../../../assets/screenshots/de/channels/posting-line.webp)

- Ein Megafon in der Kopfzeile kennzeichnet einen solchen Channel.
- Anheften, Links ändern, Anrufe oder Workflows starten und Webhooks oder Workflows einrichten können nur, die auch schreiben dürfen.
- Webhooks und Workflows des Channels schreiben weiter.
- Warst du gerade am Schreiben, als der Channel umgestellt wurde, ist dein Text noch da: Kopier ihn mit **Text kopieren**.
- In einem [mit einem anderen Space geteilten](./shared-channels.md) Channel dürfen immer alle schreiben.

## Einen Channel privat machen

Schalte in den Einstellungen **Privat** ein. Von da an sehen nur noch die jetzigen Mitglieder den Channel. Das lässt sich nicht zurücknehmen. Ein Standard-Channel kann nicht privat werden.

## Standard-Channels und der Haupt-Channel

- **Standard-Channel** nimmt alle auf, die dem Space künftig beitreten. Mit **Auch alle jetzigen Mitglieder des Space hinzufügen** kommen die Personen dazu, die schon da sind.
- **Haupt-Channel** macht diesen Channel zu dem, dem alle angehören und in dem der Space öffnet. Der bisherige Haupt-Channel bleibt ein Standard-Channel.

Ein Standard-Channel lässt sich weder archivieren noch löschen noch privat machen. Nimm ihm zuerst diese Eigenschaft.

## Alte Nachrichten löschen lassen

Ein Space kann seine Nachrichten nach einer Zahl von Tagen löschen, und Owner können einem Channel eine eigene Frist geben, unter **Aufbewahrung** in seinen Einstellungen: [Aufbewahrung](../space/retention.md#ein-channel-mit-eigener-frist). Gibt es eine Frist, steht das am Anfang des Channels.

## Einen Channel archivieren

Schalte in den Einstellungen **Archiviert** ein oder tippe `/archive`. Der Channel bleibt lesbar und in der Suche zu finden, nimmt aber keine Nachrichten, Reaktionen, Bestätigungen und Dateien mehr an. Auch bearbeiten, löschen und anheften lässt sich darin nichts. Schalte es wieder aus, um weiterzumachen.

Archiviere einen Channel, wenn ein Projekt vorbei ist: Alles bleibt, bis auf Nachrichten, deren [Frist](../space/retention.md) vorbei ist, und in der Seitenleiste steht er in blasser Schrift.

## Einen Channel löschen

Öffne das Menü und wähle **Channel löschen**. Der Channel und alles darin sind sofort für alle weg. Es gibt keinen Weg zurück; im Zweifel archiviere ihn.

## Verwandte Seiten

- [Webhooks](../integrations/webhooks.md) und [Workflows](../integrations/workflows.md) eines Channels
- [Einen Channel mit einem anderen Space teilen](./shared-channels.md)
