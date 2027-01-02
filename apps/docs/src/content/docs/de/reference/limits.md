---
title: Grenzen
description: Alle Grenzen von Nacho an einem Ort – Nachrichten, Dateien, Channels, Spaces, Einladungen, Anrufe und Integrationen.
---

Diese Grenzen gelten für jeden Space gleich. Nur die Zahl der Personen in einem Anruf kann ein Administrator deiner Installation ändern.

## Nachrichten

| Was | Grenze |
| --- | --- |
| Länge einer Nachricht | 10.000 Zeichen |
| Erwähnte Personen je Nachricht | 50 |
| Erwähnte Gruppen je Nachricht | 5 |
| Verschiedene Emoji je Nachricht | 20 |
| [Tabelle](../messages/write.md#tabellen) in einer Nachricht | 20 Spalten und 100 Zeilen unter der Kopfzeile; alle Tabellen einer Nachricht zusammen 2.020 Zellen |
| Länge einer [Formel](../messages/write.md#formeln) | 1.000 Zeichen |
| Gezeichnete Formeln je Nachricht | 50, zusammen 3.000 Zeichen; weitere zeigen ihren Quelltext |
| [Frühere Texte](../messages/write.md#einen-früheren-text-zurückholen), die je bearbeiteter Nachricht erhalten bleiben | 50 |
| Angeheftete Nachrichten je Unterhaltung | 100 |
| Eine [Bestätigung](../messages/priority.md#eine-nachricht-bestätigen) zurücknehmen | innerhalb von 5 Minuten |
| [Links](../messages/links.md) je Unterhaltung | 25, Titel bis 80 Zeichen, Adresse bis 2.000 |
| Entwürfe je Person und Space | 200 |
| Geplante Nachrichten je Person und Space | 100 |
| Wie weit im Voraus sich eine Nachricht planen lässt | 1 Minute bis 120 Tage |
| [Gespeicherte Nachrichten](../messages/saved.md) je Person und Space | 500 |
| Wie weit im Voraus sich eine Erinnerung setzen lässt | 1 Minute bis 120 Tage |
| Wie lange eine [selbstlöschende Nachricht](../messages/self-deleting.md) nach dem Öffnen lesbar ist | 1 Minute, 10 Minuten, 1 Stunde oder 1 Tag |
| Wie lange es eine selbstlöschende Nachricht höchstens gibt | 7 Tage |
| [Schlüsselwörter](../account/notifications.md#über-eigene-schlüsselwörter-benachrichtigt-werden) je Person und Space | 20 |
| Länge eines Schlüsselworts | 2 bis 50 Zeichen, höchstens 3 Wörter |
| Wie weit die [Aktivität](../messages/activity.md) zurückreicht | 30 Tage |
| [Frist](../space/retention.md), nach der Nachrichten gelöscht werden | 1 bis 3.650 Tage; eine kürzere gilt nach 7 Tagen |
| Länge eines Suchbegriffs | 200 Zeichen |
| Anfang des letzten Worts einer Suche, der das ganze findet | mindestens 3 Zeichen |
| Wort, das auch innerhalb anderer Wörter gefunden wird, mit [Wortteilen](../messages/search.md#wortteile) | mindestens 3 Zeichen |
| Nach Relevanz sortierte Suchtreffer | 500: die neuesten mit dem ganzen Wort, dann die neuesten mit seinem Anfang; mit Wortteilen die besten 500 von allen |

## Dateien und Bilder

| Was | Grenze |
| --- | --- |
| Dateien je Nachricht | 10 |
| Größe einer Datei | 100 MB |
| Dateien je Person und Stunde in einem Space | 200 |
| Länge eines in Nacho aufgenommenen [Audio- oder Videoclips](../messages/clips.md) | 5 Minuten |
| Bild eines in Nacho aufgenommenen Videoclips | 720p, 30 Bilder je Sekunde |
| Speicher je Space | 5 GB, mit gelöschten Dateien 10 GB |
| Emoji je Space | 500 |
| Animiertes Emoji | 256 KiB, 128 × 128 Pixel, 100 Einzelbilder |

## Channels und Direktnachrichten

| Was | Grenze |
| --- | --- |
| Channels je Space | 1.000 |
| Name eines Channels | 80 Zeichen |
| Thema | 250 Zeichen |
| Beschreibung | 1.000 Zeichen |
| Personen in einer Direktnachricht | 8, dich eingeschlossen |
| Gruppen in deiner Seitenleiste | 50 je Space |
| Personen in einem Anruf | 50 |
| Geteilte Bildschirme gleichzeitig in einem Anruf | 2 |

## Spaces und Personen

| Was | Grenze |
| --- | --- |
| Spaces je Account | 50 |
| Wie weit im Voraus eine Pause deiner Benachrichtigungen enden kann | 30 Tage |
| Text eines [Status](../account/status.md) | 100 Zeichen |
| Wie weit im Voraus ein Status enden kann | 366 Tage |
| Titel auf deiner [Profilkarte](../account/profile-card.md) | 100 Zeichen |
| Telefonnummer auf deiner Profilkarte | 40 Zeichen |
| Neue Spaces je Account und Tag | 5 |
| Adresse eines Space | 2 bis 63 Zeichen |
| Einen gelöschten Space wiederherstellen | innerhalb von 30 Tagen |
| Einladungen je Space und Tag, per E-Mail und Link, erneutes Senden eingeschlossen | 200 |
| Gültigkeit einer Einladung per E-Mail | 7 Tage |
| Gültigkeit eines Einladungslinks | 1 bis 30 Tage, 1 bis 1.000 Personen |
| Channels je Einladung eines Gasts | 1 bis 20 |
| [Import aus Slack](../space/import.md) | eine ZIP-Datei bis 1 GB, ein Import zur selben Zeit, 10 je Space und Tag |
| [Domains](../space/domains.md) je Space | 10 |
| Tage, die der Eintrag einer Domain fehlen darf | 7 |
| Gruppen je Space | 200 |
| Personen je Gruppe | 1.000 |
| [Rollen eines Space](../space/members-and-roles.md#eigene-rollen) | 50, Name bis 40 Zeichen, Beschreibung bis 250 |

## Integrationen

| Was | Grenze |
| --- | --- |
| Bots je Space | 50 |
| Tokens je Bot | 10 |
| Event-Abonnements je Bot | 5 |
| Aufrufe von Event-Abonnements je Space und Minute | 600 |
| Eigene Commands je Space | 100 |
| Webhooks je Channel | 10 |
| Workflows je Space | 50 |
| Workflows je Channel | 20 |
| [Verbundene Anwendungen](../integrations/ai-assistants.md) je Account | 50 |
| Zugriff einer verbundenen Anwendung | endet nach 30 Tagen ohne Nutzung, spätestens nach 90 Tagen |

Mehr zu Workflows steht in der [Workflow-Referenz](../integrations/workflow-reference.md#grenzen).

## Anmeldung

| Was | Grenze |
| --- | --- |
| Länge eines Passworts | mindestens 10 Zeichen |
| Passkeys je Account | 20 |
| Links in E-Mails zu Registrierung und Passwort | 30 Minuten, einmal |
| Fehlgeschlagene Anmeldungen | nach 10 ist der Account für ein paar Minuten gesperrt |

## „Das war zu viel in kurzer Zeit“

Nacho begrenzt auch, wie schnell jemand sendet, sucht oder reagiert. Im Alltag merkst du davon nichts. Erscheint die Meldung, warte einen Moment und versuche es noch einmal. Skripte bekommen die Antwort `429` mit der Wartezeit.
