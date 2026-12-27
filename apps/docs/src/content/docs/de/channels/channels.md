---
title: Channels
description: Was öffentliche und private Channels, Standard-Channels und der Haupt-Channel sind und wie du einen Channel findest, ihm beitrittst, ihn anlegst und verlässt.
---

Ein Channel bündelt die Unterhaltung zu einem Thema: ein Projekt, ein Team, einen Kunden. Sein Name beginnt mit `#`.

## Arten von Channels

| Art | Wer ihn sieht | Wie du hineinkommst |
| --- | --- | --- |
| Öffentlich | Alle Mitglieder des Space finden ihn und sehen Name, Thema, Beschreibung und Mitglieder. Die Nachrichten liest nur, wer beigetreten ist. | Ein Klick auf **Beitreten**. |
| Privat (Schloss) | Nur seine Mitglieder. Andere finden ihn nicht und lesen nichts darin. Owner können erfahren, dass es ihn gibt, mit Name und Zahl der Mitglieder, aber nur über die API. | Jemand im Channel fügt dich hinzu. |
| **Standard-Channel** | Ein öffentlicher Channel, dem alle von selbst angehören, die dem Space beitreten. | Von selbst; du kannst ihn verlassen. |
| **Haupt-Channel** | Der eine Standard-Channel, dem immer alle Mitglieder angehören. | Von selbst; niemand kann ihn verlassen. |

Gäste sehen nur die Channels, in die sie eingeladen wurden: [Gäste](../space/guests.md).

Ein Bot in einem Channel und eine [Anwendung](../integrations/ai-assistants.md), die eines seiner Mitglieder verbunden hat, können mitlesen, auch in privaten Channels.

## Einen Channel finden und beitreten

![Die Liste aller öffentlichen Channels mit den Knöpfen zum Öffnen und Verlassen](../../../../assets/screenshots/de/channels/browse.webp)

1. Wähle **Channels durchstöbern** unter deinen Channels in der Seitenleiste.
2. Gib einen Teil des Namens ein, um die Liste einzuengen.
3. Wähle **Beitreten**. Du kannst alles lesen, was vorher geschrieben wurde; es zählt nicht als ungelesen.

Auch `/join #name` und der [Schnellwechsler](../start/interface.md#mit-dem-schnellwechsler-überallhin) führen dorthin.

## Einen Channel anlegen

Owner und Admins können immer Channels anlegen, alle anderen, wenn ihre [Rolle](../space/members-and-roles.md#was-mitglieder-und-gäste-dürfen) es erlaubt.

![Der Dialog für einen neuen Channel mit Name, Privat, Thema und Beschreibung](../../../../assets/screenshots/de/channels/create.webp)

1. Klick auf das Pluszeichen neben **Channels** in der Seitenleiste (**Channel anlegen**).
2. Fülle **Name** aus: bis zu 80 Kleinbuchstaben, Ziffern und Bindestriche. Jeden Namen gibt es im Space nur einmal.
3. Schalte **Privat** ein, wenn nur hinzugefügte Personen den Channel sehen sollen.
4. Ergänze ein **Thema** (eine Zeile in der Kopfzeile) und eine **Beschreibung** (wofür der Channel da ist).
5. Wähle **Channel anlegen** und [füge dann Personen hinzu](./manage.md#personen-hinzufügen-und-entfernen).

:::note
Ein privater Channel kann nie öffentlich werden. Umgekehrt geht es.
:::

## Einen Channel verlassen

Öffne das Menü mit den drei Punkten in der Kopfzeile und wähle **Channel verlassen**.

Einem öffentlichen Channel kannst du jederzeit wieder beitreten. In einen privaten kommst du nur zurück, wenn dich jemand hinzufügt. Bist du die letzte Person in einem privaten Channel, wird er mit allem darin gelöscht.

## Gute Namen

Ein gemeinsamer Anfang hält verwandte Channels in der sortierten Liste zusammen, zum Beispiel `projekt-website`, `projekt-app` und `team-design`.

## Grenzen

- 1.000 Channels je Space, archivierte eingeschlossen.
- Thema bis 250, Beschreibung bis 1.000 Zeichen.

## Verwandte Seiten

- [Einen Channel verwalten](./manage.md)
- [Die Seitenleiste ordnen](./sidebar.md)
