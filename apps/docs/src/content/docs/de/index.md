---
title: Dokumentation zu Nacho
description: Nacho ist ein Team-Chat mit Channels, Threads, Direktnachrichten, Dateien, Suche und Anrufen. Diese Seiten erklären, wie du ihn benutzt, einen Space führst und andere Systeme anbindest.
---

![Das Fenster von Nacho mit Space-Leiste, Seitenleiste, dem Verlauf eines Channels und dem Eingabefeld](../../../assets/screenshots/de/start/interface.webp)

## Womit du anfängst

| Du willst … | Lies |
| --- | --- |
| verstehen, woraus Nacho besteht | [Überblick](./start/overview.md) |
| dich zum ersten Mal anmelden | [Account anlegen und anmelden](./start/account.md) |
| dich im Fenster zurechtfinden | [Die Oberfläche](./start/interface.md) |
| Nachrichten schreiben, formatieren und ändern | [Nachrichten schreiben](./messages/write.md) |
| weniger oder mehr Benachrichtigungen | [Benachrichtigungen](./account/notifications.md) |
| einen Space für dein Team einrichten | [Spaces](./start/spaces.md), danach [Mitglieder und Rollen](./space/members-and-roles.md) |
| von Slack zu Nacho umziehen | [Import aus Slack](./space/import.md) |
| etwas ohne Code automatisieren | [Workflows](./integrations/workflows.md) |
| Nacho über deinen KI-Assistenten nutzen | [Einen KI-Assistenten verbinden](./integrations/ai-assistants.md) |
| ein anderes System anbinden | [Integrationen: welche passt](./integrations/overview.md) |
| wissen, wer was darf | [Rechte](./reference/permissions.md) |
| ein Problem lösen | [Fehlerbehebung](./reference/troubleshooting.md) |
| Nacho selbst betreiben | [Nacho installieren](./installation/overview.md) |

## Wie die Seiten aufgebaut sind

Jede Seite behandelt ein Thema und steht für sich. Zuerst steht da, was eine Funktion ist und wer sie nutzen darf, dann Schritt für Schritt die Bedienung, danach die Grenzen.

- Fetter Text ist eine Beschriftung aus der Oberfläche, genau so geschrieben wie dort.
- <kbd>Mod</kbd> steht für <kbd>Strg</kbd> unter Windows und Linux und für <kbd>⌘ Command</kbd> auf dem Mac.
- `https://chat.example.com` steht für die Adresse deiner Nacho-Installation.
- Die Bilder zeigen die dunkle Darstellung auf einem Computer. In einem schmalen Fenster sitzen dieselben Funktionen an anderer Stelle; wo es darauf ankommt, steht es im Text.

## Für KI-Assistenten und Skripte

Jede Seite gibt es auch als reines Markdown: Folge „Als Markdown ansehen“ unter dem Titel oder ersetze den Schrägstrich am Ende der Adresse durch `.md`. Nur diese Startseite heißt `index.md`. Zwei Verzeichnisse helfen, die passende Seite zu finden:

- [llms.txt](https://u-nik.github.io/nacho-chat/llms.txt) nennt alle Seiten mit ihrer Beschreibung.
- [de/llms-full.txt](https://u-nik.github.io/nacho-chat/de/llms-full.txt) enthält den vollen Text aller deutschen Seiten in einer Datei.

## Nacho selbst betreiben

Nacho ist Software, die du auf deinem eigenen Server oder Kubernetes-Cluster installierst. Wie das geht, mit Docker Compose oder Helm, steht unter [Nacho installieren](./installation/overview.md).
