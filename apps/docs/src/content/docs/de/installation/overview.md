---
title: Nacho installieren
description: Welche Art der Installation passt, was ein Server oder Cluster braucht und was eine Installation für ihre Benutzer festlegt.
---

Du betreibst Nacho auf deinem eigenen Server oder Kubernetes-Cluster. Es gibt zwei Wege, es zu installieren. Beide führen zur selben Anwendung mit denselben Funktionen, außer wo die Tabelle etwas anderes sagt.

| | [Docker Compose](./docker-compose.md) | [Kubernetes mit Helm](./kubernetes.md) |
| --- | --- | --- |
| Passt für | Einen Server und ein Team, das schnell anfangen will | Einen vorhandenen Cluster oder eine Installation, die den Ausfall eines Servers überstehen muss |
| Du brauchst | Einen Linux-Server mit Docker | Kubernetes ab Version 1.34 und Helm |
| Zertifikate für HTTPS | Enthalten | cert-manager oder eigene Zertifikate |
| Während einer Aktualisierung | Etwa eine Minute ohne Nacho | Keine Unterbrechung mit dem [Produktionsprofil](./production.md), sonst hin und wieder ein paar Minuten |
| [Anrufe](./calls.md) und Prüfung auf Viren | Nein | Ja |
| Mehrere Server | Nein | Ja |

Es gibt kein Werkzeug, das eine Installation vom einen Weg auf den anderen umzieht. Wenn du schon weißt, dass du mehrere Server oder Anrufe brauchst, fang mit Kubernetes an.

## Was du brauchst

- Zwei Hostnamen, die auf den Server oder den Cluster zeigen, zum Beispiel `chat.example.com` für Nacho und `files.chat.example.com` für hochgeladene Dateien.
- Die Ports 80 und 443, erreichbar für alle, die Nacho benutzen. Für Zertifikate von Let's Encrypt müssen sie aus dem Internet erreichbar sein.
- Einen SMTP-Server, der E-Mails verschickt. Ohne ihn kann niemand eine Adresse bestätigen oder ein Passwort zurücksetzen.
- 2 CPU-Kerne, 4 GB Arbeitsspeicher und 40 GB Speicherplatz für ein kleines Team. Den meisten Platz brauchen Dateien: Ein Space fasst bis zu 5 GB, und gelöschte Dateien zählen noch 30 Tage mit. Mit Docker Compose braucht die [Sicherung](./backup.md#docker-compose) auf demselben Server noch einmal bis zum Vierfachen.

## Was eine Installation festlegt

Manches, was diese Seiten beschreiben, hängt davon ab, wie eine Installation eingerichtet ist. Fehlt etwas, frag ihren Administrator. Wie man es ändert, steht unter [Einstellungen](./settings.md).

| Thema | Mögliche Unterschiede |
| --- | --- |
| Registrierung | Für alle offen, nur für bestimmte Adressen oder nur über den Administrator |
| Spaces anlegen | Alle oder nur die Administratoren |
| Anmeldung | Mit Passwort, über Anbieter wie Google oder Microsoft oder beides |
| [Anrufe](../messages/calls.md) | An oder aus, und wie viele Personen teilnehmen |
| [Vorschauen für Links](../messages/write.md#vorschauen-für-links) | An oder aus |
| Ausgehende Aufrufe von [Integrationen](../integrations/overview.md) | An oder aus, und welche Systeme im internen Netz erreichbar sind |
| [Verbundene Anwendungen](../integrations/ai-assistants.md) | An oder aus, und welche Anwendungen die Installation selbst nennt |
| [Prüfung auf Viren](../messages/files.md#die-prüfung-auf-viren) | An oder aus |
| [Suche](../messages/search.md#wortteile) | Ob sie Wortteile findet |
| Benachrichtigungen | Ob Web-Push und E-Mail eingerichtet sind |

## Verwandte Seiten

- [Produktion auf Kubernetes](./production.md): mehrere Server, Größen, eigene Datenspeicher.
- [Sichern und wiederherstellen](./backup.md)
- [Aktualisieren und warten](./maintenance.md)
