---
title: Rechte
description: Die vollständige Tabelle, was Owner, Admins, Mitglieder und Gäste in einem Space dürfen, und welche Rechte der Space vergeben kann.
---

Wofür die Rollen da sind und wie du eine änderst, steht unter [Mitglieder und Rollen](../space/members-and-roles.md).

„Einstellung“ heißt: erlaubt, wenn es die [Einstellungen des Space](../space/settings.md) so vorsehen. Wie die Einstellung heißt, steht im [letzten Abschnitt](#rechte-die-der-space-vergeben-kann).

## Space und Mitglieder

| Aktion | Owner | Admin | Mitglied | Gast |
| --- | --- | --- | --- | --- |
| Die Einstellungen des Space ändern | ja | ja | nein | nein |
| Den Space für [verbundene Anwendungen](../integrations/ai-assistants.md) öffnen | ja | nein | nein | nein |
| Die [Domains](../space/domains.md) sehen, hinzufügen und entfernen, deren Adressen beitreten dürfen | ja | nein | nein | nein |
| Mitglieder einladen | ja | ja | Einstellung | nein |
| Gäste einladen | ja | ja | nein | nein |
| Ein Mitglied zum Gast machen und einen Gast zum Mitglied | ja | ja | nein | nein |
| Die Rollen Admin und Mitglied vergeben | ja | ja, außer an Owner | nein | nein |
| Personen deaktivieren oder entfernen | ja | ja, außer Owner | nein | nein |
| Owner ernennen und zurückstufen | ja | nein | nein | nein |
| Festlegen, nach wie vielen Tagen [Nachrichten gelöscht werden](../space/retention.md), im Space oder in einem Channel | ja | nein | nein | nein |
| Das Audit-Protokoll lesen | ja | nein | nein | nein |
| [Einen Workspace aus Slack importieren](../space/import.md) | ja | nein | nein | nein |
| Den Space exportieren | ja | nein | nein | nein |
| Den Space löschen und wiederherstellen | ja | nein | nein | nein |
| Einen eigenen [Status](../account/status.md) setzen | ja | ja | ja | ja |
| Die eigene [Profilkarte](../account/profile-card.md) ausfüllen | ja | ja | ja | ja |
| E-Mail-Adresse und Telefonnummer anderer sehen | ja | ja | ja | nein |
| Den Space verlassen | ja, außer als letzter Owner | ja | ja | ja |

## Channels

| Aktion | Owner | Admin | Mitglied | Gast |
| --- | --- | --- | --- | --- |
| Öffentliche Channels durchstöbern und betreten | ja | ja | ja | nein |
| Channels anlegen | ja | ja | Einstellung | nein |
| Thema und Beschreibung ändern | ja | ja | in ihren Channels | nein |
| Umbenennen | ja | ja | selbst angelegte Channels | nein |
| Privat machen | in ihren Channels | in ihren Channels | selbst angelegte Channels, denen sie angehören | nein |
| [Nur bestimmte Personen schreiben lassen](../channels/manage.md#nur-bestimmte-personen-schreiben-lassen) und sie benennen | in ihren Channels | in ihren Channels | selbst angelegte Channels, denen sie angehören | nein |
| Mitglieder hinzufügen | ja | ja | in ihren Channels | nein |
| Gäste hinzufügen | ja | ja | nein | nein |
| Personen entfernen | ja | ja | nein | nein |
| Standard-Channels und Haupt-Channel festlegen | ja | ja | nein | nein |
| Archivieren und löschen | ja | ja | nein | nein |
| Mit einem anderen Space teilen | ja | ja | nein | nein |
| Die Namen aller privaten Channels sehen und ihre [Aufbewahrung](../space/retention.md#ein-channel-mit-eigener-frist) festlegen | ja | nein | nein | nein |
| Private Channels ohne aktives Mitglied löschen | ja, nur über die API | nein | nein | nein |

Owner und Admins haben diese Rechte in öffentlichen Channels und in den privaten, denen sie angehören. Lesen kann einen privaten Channel niemand von außen, egal mit welcher Rolle.

## Nachrichten

| Aktion | Owner | Admin | Mitglied | Gast |
| --- | --- | --- | --- | --- |
| Schreiben, reagieren, Dateien hochladen, suchen | ja | ja | ja | in ihren Channels |
| Eigene Nachrichten bearbeiten und löschen | ja | ja | ja | ja |
| Nachrichten anderer bearbeiten | nein | nein | nein | nein |
| Nachrichten anderer löschen, ihre Dateien entfernen | ja | ja | nein | nein |
| Nachrichten anheften und lösen, auch die anderer | ja | ja | ja | ja |
| Nachrichten, die sie lesen können, dorthin weiterleiten, wo sie schreiben dürfen | ja | ja | ja | ja |
| Links einer Unterhaltung hinzufügen, ändern, verschieben und entfernen, auch die anderer | ja | ja | ja | ja |
| Nachrichten planen | ja | ja | ja | ja |
| Nachrichten für später speichern, mit Erinnerung | ja | ja | ja | ja |
| Sich über [eigene Schlüsselwörter](../account/notifications.md#über-eigene-schlüsselwörter-benachrichtigt-werden) benachrichtigen lassen | ja | ja | ja | ja |
| `@channel` und `@here` verwenden | ja | ja | Einstellung | Einstellung |
| Eine Direktnachricht öffnen | mit allen | mit allen | mit allen | mit Personen in ihren Channels |
| Anrufe starten und ihnen beitreten | ja | ja | ja | ja |
| Die eingebauten Commands verwenden | ja | ja | ja | ja |

In einem Channel, in dem [nur bestimmte Personen schreiben dürfen](../channels/manage.md#nur-bestimmte-personen-schreiben-lassen), müssen Mitglieder und Gäste auf seiner Liste stehen, um dort Nachrichten zu schreiben, dorthin weiterzuleiten oder zu planen, einen Anruf oder einen Workflow zu starten, etwas anzuheften oder Links zu ändern. Lesen, reagieren, einem Anruf beitreten und eigene Nachrichten ändern können sie weiterhin, und in Threads antworten, solange der Channel nicht auch das einschränkt.

## Gruppen, Emoji und Integrationen

| Aktion | Owner | Admin | Mitglied | Gast |
| --- | --- | --- | --- | --- |
| Gruppen sehen und erwähnen, einer angehören | ja | ja | ja | nein |
| Gruppen anlegen und ändern | ja | ja | Einstellung, nur eigene | nein |
| Emoji zum Space hinzufügen | ja | ja | Einstellung | nein |
| Emoji des Space entfernen | ja | ja | selbst hinzugefügte | nein |
| Bots, Tokens, Webhooks, Commands, Event-Abonnements und Workflows verwalten | ja | ja | Einstellung | nein |
| Workflows starten, Commands des Space ausführen | ja | ja | ja | nein |
| Eine [eigene Anwendung](../integrations/ai-assistants.md) verbinden | Einstellung | Einstellung | Einstellung | nein |

## Rechte, die der Space vergeben kann

| Einstellung | Anfangs |
| --- | --- |
| **Mitglieder dürfen einladen** | aus |
| **Mitglieder dürfen Channels anlegen** | an |
| **Mitglieder dürfen @channel und @here verwenden** | an |
| **Mitglieder dürfen Gruppen anlegen** | aus |
| **Mitglieder dürfen Emoji hinzufügen** | an |
| **Mitglieder dürfen Bots verwalten** | aus |
| **Diesen Space für Anwendungen öffnen**, das ändern nur Owner | aus |
| **Gäste dürfen @channel und @here verwenden**, nur wenn es auch Mitglieder dürfen | aus |

Was jede davon bewirkt, steht unter [Einstellungen des Space](../space/settings.md).
