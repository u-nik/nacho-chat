---
title: Rechte
description: Die vollständige Tabelle, was Owner, Admins, Mitglieder und Gäste in einem Space dürfen, und welches Recht eine Rolle des Space dafür braucht.
---

Wofür die Rollen da sind, wie du eine anlegst und wie du sie vergibst, steht unter [Mitglieder und Rollen](../space/members-and-roles.md).

„Einstellung“ heißt: erlaubt, wenn der Space es allen mit der Rolle **Mitglied** oder **Gast** erlaubt. Was anfangs an ist, steht im [letzten Abschnitt](#was-mitglieder-und-gäste-anfangs-dürfen).

In der letzten Spalte geht es um [Rollen des Space](../space/members-and-roles.md#eigene-rollen). Dort steht, welches Recht eine Rolle braucht. „Ja“ heißt, dass alle mit einer solchen Rolle es dürfen, „nein“, dass keine Rolle es erlaubt.

## Space und Mitglieder

| Aktion | Owner | Admin | Mitglied | Gast | Rolle des Space |
| --- | --- | --- | --- | --- | --- |
| Die Einstellungen des Space ändern | ja | ja | nein | nein | **Space verwalten** |
| Den Space für [verbundene Anwendungen](../integrations/ai-assistants.md) öffnen | ja | nein | nein | nein | nein |
| Die [Domains](../space/domains.md) sehen, hinzufügen und entfernen, deren Adressen beitreten dürfen | ja | nein | nein | nein | nein |
| Mitglieder einladen | ja | ja | Einstellung | nein | **Mitglieder einladen** |
| Gäste einladen | ja | ja | nein | nein | **Gäste verwalten** |
| Ein Mitglied zum Gast machen und einen Gast zum Mitglied | ja | ja | nein | nein | **Mitglieder verwalten** und **Gäste verwalten** |
| Andere Rollen als Owner vergeben | ja | ja, außer an Owner und keine, die mehr erlaubt als die eigene | nein | nein | **Mitglieder verwalten**, soweit die eigene Rolle es erlaubt |
| Rollen des Space anlegen, ändern und löschen | ja | nein | nein | nein | nein |
| Festlegen, was Mitglieder und Gäste dürfen | ja | ja | nein | nein | **Space verwalten**, soweit die eigene Rolle es erlaubt |
| Personen deaktivieren oder entfernen | ja | ja, außer Owner | nein | nein | **Mitglieder verwalten**, außer Owner und Personen, deren Rolle mehr erlaubt |
| Owner ernennen und herabstufen | ja | nein | nein | nein | nein |
| Festlegen, nach wie vielen Tagen [Nachrichten gelöscht werden](../space/retention.md), im Space oder in einem Channel | ja | nein | nein | nein | nein |
| [Selbstlöschende Nachrichten](../messages/self-deleting.md) erlauben | ja | nein | nein | nein | nein |
| [Formeln](../space/settings.md#formeln) einschalten | ja | nein | nein | nein | nein |
| Das Audit-Protokoll lesen | ja | nein | nein | nein | **Audit-Protokoll lesen** |
| [Einen Workspace aus Slack importieren](../space/import.md) | ja | nein | nein | nein | nein |
| Den Space exportieren | ja | nein | nein | nein | nein |
| Den Space löschen und wiederherstellen | ja | nein | nein | nein | nein |
| Einen eigenen [Status](../account/status.md) setzen | ja | ja | ja | ja | ja |
| Die eigene [Profilkarte](../account/profile-card.md) ausfüllen | ja | ja | ja | ja | ja |
| E-Mail-Adresse und Telefonnummer anderer sehen | ja | ja | ja | nein | ja |
| Den Space verlassen | ja, außer als letzter Owner | ja | ja | ja | ja |

## Channels

| Aktion | Owner | Admin | Mitglied | Gast | Rolle des Space |
| --- | --- | --- | --- | --- | --- |
| Öffentliche Channels durchstöbern und betreten | ja | ja | ja | nein | ja |
| Channels anlegen | ja | ja | Einstellung | nein | **Channels anlegen** |
| Thema und Beschreibung ändern | ja | ja | in ihren Channels | nein | **Channels verwalten**, sonst wie Mitglieder |
| Umbenennen | ja | ja | selbst angelegte Channels | nein | **Channels verwalten**, sonst wie Mitglieder |
| Privat machen | in ihren Channels | in ihren Channels | selbst angelegte Channels, denen sie angehören | nein | **Channels verwalten**, sonst wie Mitglieder |
| [Nur bestimmte Personen schreiben lassen](../channels/manage.md#nur-bestimmte-personen-schreiben-lassen) und sie benennen | in ihren Channels | in ihren Channels | selbst angelegte Channels, denen sie angehören | nein | **Channels verwalten**, sonst wie Mitglieder |
| Mitglieder hinzufügen | ja | ja | in ihren Channels | nein | **Channels verwalten**, sonst wie Mitglieder |
| Gäste hinzufügen | ja | ja | nein | nein | **Gäste verwalten** |
| Personen entfernen | ja | ja | nein | nein | **Channels verwalten** |
| Standard-Channels und Haupt-Channel festlegen | ja | ja | nein | nein | **Channels verwalten** |
| Archivieren und löschen | ja | ja | nein | nein | **Channels verwalten** |
| Mit einem anderen Space teilen | ja | ja | nein | nein | **Channels mit anderen Spaces teilen** |
| Die Namen aller privaten Channels sehen und ihre [Aufbewahrung](../space/retention.md#ein-channel-mit-eigener-frist) festlegen | ja | nein | nein | nein | nein |
| Private Channels ohne aktives Mitglied löschen | ja, nur über die API | nein | nein | nein | nein |

Owner, Admins und alle mit **Channels verwalten** haben diese Rechte in öffentlichen Channels und in den privaten, denen sie angehören. Lesen kann einen privaten Channel niemand von außen, egal mit welcher Rolle.

## Nachrichten

| Aktion | Owner | Admin | Mitglied | Gast | Rolle des Space |
| --- | --- | --- | --- | --- | --- |
| Schreiben, reagieren, Dateien hochladen, suchen | ja | ja | ja | in ihren Channels | ja |
| Eigene Nachrichten bearbeiten und löschen, ihren [Bearbeitungsverlauf](../messages/write.md#einen-früheren-text-zurückholen) sehen | ja | ja | ja | ja | ja |
| Nachrichten anderer bearbeiten, ihren Bearbeitungsverlauf sehen | nein | nein | nein | nein | nein |
| Nachrichten anderer löschen, ihre Dateien entfernen | ja | ja | nein | nein | **Nachrichten anderer löschen**, in Unterhaltungen, denen sie angehören |
| Eine Nachricht als wichtig oder dringend kennzeichnen und um [Bestätigung](../messages/priority.md) bitten | ja | ja | ja | ja | ja |
| Nachrichten anderer bestätigen | ja | ja | ja | ja | ja |
| Nachrichten anheften und lösen, auch die anderer | ja | ja | ja | ja | ja |
| Nachrichten, die sie lesen können, dorthin weiterleiten, wo sie schreiben dürfen | ja | ja | ja | ja | ja |
| Links einer Unterhaltung hinzufügen, ändern, verschieben und entfernen, auch die anderer | ja | ja | ja | ja | ja |
| Nachrichten planen | ja | ja | ja | ja | ja |
| [Selbstlöschende Nachrichten](../messages/self-deleting.md) senden und die anderer öffnen, die gesendet wurden, seit sie zur Unterhaltung gehören | wenn der Space es erlaubt | wenn der Space es erlaubt | wenn der Space es erlaubt | wenn der Space es erlaubt | wenn der Space es erlaubt |
| Nachrichten für später speichern, mit Erinnerung | ja | ja | ja | ja | ja |
| Sich über [eigene Schlüsselwörter](../account/notifications.md#über-eigene-schlüsselwörter-benachrichtigt-werden) benachrichtigen lassen | ja | ja | ja | ja | ja |
| `@channel` und `@here` verwenden | ja | ja | Einstellung | Einstellung | **@channel und @here verwenden** |
| Eine Direktnachricht öffnen | mit allen | mit allen | mit allen | mit Personen in ihren Channels | mit allen |
| Anrufe starten und ihnen beitreten | ja | ja | ja | ja | ja |
| Die eingebauten Commands verwenden | ja | ja | ja | ja | ja |

In einem Channel, in dem [nur bestimmte Personen schreiben dürfen](../channels/manage.md#nur-bestimmte-personen-schreiben-lassen), müssen alle außer Ownern, Admins und Personen mit **Channels verwalten** auf seiner Liste stehen, um dort Nachrichten zu schreiben, dorthin weiterzuleiten oder zu planen, einen Anruf oder einen Workflow zu starten, etwas anzuheften oder Links zu ändern. Lesen, reagieren, Nachrichten bestätigen, einem Anruf beitreten und eigene Nachrichten ändern können sie weiterhin, und in Threads antworten, solange der Channel nicht auch das einschränkt.

## Gruppen, Emoji und Integrationen

| Aktion | Owner | Admin | Mitglied | Gast | Rolle des Space |
| --- | --- | --- | --- | --- | --- |
| Gruppen sehen und erwähnen, einer angehören | ja | ja | ja | nein | ja |
| Gruppen anlegen und ändern | ja | ja | Einstellung, nur eigene | nein | **Gruppen anlegen**, nur eigene; **Gruppen anderer verwalten**, alle |
| Emoji zum Space hinzufügen | ja | ja | Einstellung | nein | **Emoji hinzufügen** |
| Emoji des Space entfernen | ja | ja | selbst hinzugefügte | nein | selbst hinzugefügte; **Emoji anderer entfernen**, alle |
| Bots, Tokens, Webhooks, Commands, Event-Abonnements und Workflows verwalten | ja | ja | Einstellung | nein | **Integrationen verwalten** |
| Workflows starten, Commands des Space ausführen | ja | ja | ja | nein | ja |
| Eine [eigene Anwendung](../integrations/ai-assistants.md) verbinden | wenn der Space dafür offen ist | wenn der Space dafür offen ist | wenn der Space dafür offen ist | nein | wenn der Space dafür offen ist |

## Was Mitglieder und Gäste anfangs dürfen

| Rolle | Recht | Anfangs |
| --- | --- | --- |
| **Mitglied** | **Mitglieder einladen** | aus |
| **Mitglied** | **Channels anlegen** | an |
| **Mitglied** | **@channel und @here verwenden** | an |
| **Mitglied** | **Gruppen anlegen** | aus |
| **Mitglied** | **Emoji hinzufügen** | an |
| **Mitglied** | **Integrationen verwalten** | aus |
| **Gast** | **@channel und @here verwenden**, nur wenn es auch Mitglieder dürfen | aus |

Wie du das änderst, steht unter [Was Mitglieder und Gäste dürfen](../space/members-and-roles.md#was-mitglieder-und-gäste-dürfen). Ob sich Anwendungen mit dem Space verbinden dürfen, ist eine seiner [Einstellungen](../space/settings.md#verbundene-anwendungen), die nur Owner ändern.

:::note
**Integrationen verwalten** ist ein weitreichendes Recht: Ein Bot kann jeden Channel lesen, zu dem er hinzugefügt wird, und weitergeben, was dort steht. **Mitglieder verwalten** ist ein weiteres: Wer es hat, kann alle übrigen Rechte der eigenen Rolle weitergeben.
:::
