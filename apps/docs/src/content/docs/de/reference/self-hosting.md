---
title: Selbst betreiben
description: Was Administratoren brauchen, um Nacho selbst zu betreiben, und was eine Installation für ihre Benutzer festlegt.
---

Nacho läuft auf einem Kubernetes-Cluster und wird mit einem Helm-Chart installiert. Diese Seite ist nur ein Wegweiser: Die Anleitungen für den Betrieb liegen im Repository, neben dem Code, den sie beschreiben, und sind auf Englisch.

## Anleitungen

| Thema | Wo |
| --- | --- |
| Voraussetzungen, Installation, Aktualisierung | [Operations](https://github.com/u-nik/nacho-chat/blob/main/docs/operations.md) |
| Alle Einstellungen des Charts | [values.yaml](https://github.com/u-nik/nacho-chat/blob/main/.infra/values.yaml) |
| Anmeldung und Identitätsanbieter | [Operations: Sign-in](https://github.com/u-nik/nacho-chat/blob/main/docs/operations.md#sign-in) |
| Sicherung und Wiederherstellung | [Operations: Restore](https://github.com/u-nik/nacho-chat/blob/main/docs/operations.md#restore) |
| Wie Nacho gebaut ist und warum | [Specification](https://github.com/u-nik/nacho-chat/blob/main/docs/specification.md) |
| Auf dem eigenen Computer ausprobieren | [README](https://github.com/u-nik/nacho-chat#readme) |

## Was eine Installation festlegt

Manches, was diese Seiten beschreiben, hängt davon ab, wie deine Installation eingerichtet ist. Fehlt etwas, frag ihren Administrator.

| Thema | Mögliche Unterschiede |
| --- | --- |
| Registrierung | Für alle offen, nur für bestimmte Adressen oder nur über den Administrator |
| Spaces anlegen | Alle oder nur die Administratoren |
| Anmeldung | Mit Passwort, über Anbieter wie Google oder Microsoft oder beides |
| [Anrufe](../messages/calls.md) | An oder aus, und wie viele Personen teilnehmen |
| [Vorschauen für Links](../messages/write.md#vorschauen-für-links) | An oder aus |
| Ausgehende Aufrufe von [Integrationen](../integrations/overview.md) | An oder aus, und welche Systeme im internen Netz erreichbar sind |
| [Verbundene Anwendungen](../integrations/ai-assistants.md) | An oder aus, und welche Anwendungen die Installation selbst nennt |
| [Prüfung auf Viren](../messages/files.md#die-prüfung-auf-viren) | An oder aus, und ob ungeprüfte Bilder im Verlauf erscheinen |
| Benachrichtigungen | Ob Web-Push und E-Mail eingerichtet sind |
