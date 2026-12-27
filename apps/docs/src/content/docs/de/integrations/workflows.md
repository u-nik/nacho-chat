---
title: Einen Workflow bauen
description: Wiederkehrende Arbeit ohne Programmieren automatisieren – mit einer Vorlage oder Schritt für Schritt, gezeigt an einem Urlaubsantrag mit Freigabe.
---

Ein Workflow ist eine Liste von Schritten, die von selbst ablaufen. Etwas startet ihn, etwa ein Klick, ein Stichwort oder eine Uhrzeit, und dann schreibt er Nachrichten, bittet um eine Entscheidung oder sammelt Antworten.

Diese Seite baut einen Urlaubsantrag: Jemand füllt ein Formular aus, die Leitung genehmigt oder lehnt per Button ab, und die Antwort kommt zurück. Alle Auslöser, Schritte und Variablen stehen in der [Workflow-Referenz](./workflow-reference.md).

## Einen Workflow benutzen

Hat ein Channel Workflows, die man von Hand startet, zeigt sein Eingabefeld einen Blitz; auf dem Telefon oder in einem schmalen Fenster erst, wenn du im Feld bist.

1. Wähle **Workflow starten**, den Blitz.
2. Such dir den Workflow aus.
3. Öffnet sich ein Formular, füll es aus und schick es ab.

![Das Menü des Blitzes mit den Workflows des Channels](../../../../assets/screenshots/de/integrations/workflow-start.webp)

![Das Formular eines Urlaubsantrags mit erstem Tag, letztem Tag, Vertretung und Notiz](../../../../assets/screenshots/de/integrations/workflow-form.webp)

Gäste können keine Workflows von Hand starten; Stichwort, Reaktion und Beitritt zählen aber auch bei ihnen. Wo [nur bestimmte Personen schreiben dürfen](../channels/manage.md#nur-bestimmte-personen-schreiben-lassen), starten nur diese einen von Hand. Gäste können in ihren Channels außerdem Buttons und Formulare beantworten.

## Einen Workflow anlegen

Du brauchst das Recht, [Bots zu verwalten](./overview.md#wer-sie-einrichten-darf).

1. Öffne das Menü des Space und wähle **Workflows**, dann **Neuer Workflow**.
2. Wähle unter **Beginnen mit** zwischen **Einer Vorlage**, **Leer** und **Einer Datei**.
3. Gib ihm einen Namen und wähle unter **Handelt als** den Bot, in dessen Namen er schreibt. Der Bot lässt sich später nicht ändern.
4. Wähle **Anlegen und öffnen**.

Der Editor öffnet sich. Der Workflow ist ein Entwurf: Noch läuft nichts.

![Die Liste der Workflows mit Auslöser und Zustand](../../../../assets/screenshots/de/integrations/workflow-list.webp)

### Vorlagen

| Vorlage | Was sie tut |
| --- | --- |
| Antrag mit Freigabe | Nimmt einen Antrag in einem Formular auf und bittet eine Person, ihn freizugeben oder abzulehnen |
| Auf ein Stichwort antworten | Antwortet im Thread jeder Nachricht, die um Hilfe bittet |
| Mit einer Reaktion sammeln | Verlinkt eine Nachricht in einem anderen Channel, sobald jemand mit 🔖 reagiert |
| Meldung eines Systems | Schreibt, was ein anderes System meldet, etwa einen Build oder einen Alarm |
| Wöchentliche Runde | Fragt jeden Montagmorgen, woran alle arbeiten |
| Neue Mitglieder begrüßen | Begrüßt alle, die einem Channel beitreten, mit Namen |

Nach der Wahl einer Vorlage markiert der Editor, was noch eine Entscheidung braucht, etwa eine Person oder einen Channel.

## Beispiel: Urlaubsantrag mit Freigabe

![Der Editor mit einem Formular beim Start, einer Nachricht mit zwei Buttons und einer Verzweigung](../../../../assets/screenshots/de/integrations/workflow-editor.webp)

1. Der Auslöser: Wähle unter **Auslöser** **Von Hand**.
2. Das Formular: Wähle **Schritt hinzufügen** → **Antworten in einem Formular sammeln**. Gib ihm den Titel „Urlaub beantragen“ und den Schlüssel `request`. Füge die Felder Erster Tag und Letzter Tag als **Datum** hinzu, die Vertretung als **Mitglied** und eine Notiz als **Langer Text**. Als erster Schritt öffnet sich das Formular gleich beim Start des Workflows.
3. Die Frage: Wähle **Schritt hinzufügen** → **Nachricht mit Buttons senden**. Wähle unter **Senden an** **Einen anderen Channel** und den Channel eurer Leitung. Mit **Variable einfügen** setzt du die Antworten in den Text. Gib dem Schritt den Schlüssel `decision`, füge die Buttons Genehmigen und Ablehnen hinzu und lege unter **Wer wählen darf** fest, wer entscheidet.
4. Die Antwort: Wähle **Schritt hinzufügen** → **Verzweigen**. Der erste Zweig läuft, wenn der gewählte Button von `decision` gleich „Genehmigen“ ist, der zweite bei „Ablehnen“. Setze in jeden einen Schritt **Nachricht senden** und schick ihn an die Person, die den Lauf gestartet hat.
5. Wähle **Speichern**.

Das sieht die Leitung:

![Die Nachricht des Bots im Channel der Leitung mit den Buttons Genehmigen und Ablehnen](../../../../assets/screenshots/de/integrations/workflow-request.webp)

Die erste Wahl entscheidet. Danach zeigt die Nachricht, wer was gewählt hat, und der Lauf geht weiter.

## Veröffentlichen und einschalten

Ein Workflow läuft erst, wenn beides erledigt ist:

1. Wähle **Veröffentlichen**. Fehlt etwas, markiert der Editor die Stelle.
2. Wähle unter **Channels** einen Channel und dann **Einschalten**. Der Bot kommt in den Channel.

Wiederhole den zweiten Schritt für jeden Channel, in dem er laufen soll, bis zu 25. Einschalten kannst du ihn nur in Channels, denen du angehörst und zu denen du Personen hinzufügen darfst; wo nur bestimmte Personen schreiben dürfen, musst du dazugehören. Das gilt auch, wenn du einen Workflow veröffentlichst oder änderst, der schon in einem solchen Channel läuft oder dorthin schreibt.

:::tip
Probiere einen neuen Workflow in einem privaten Channel aus, in dem nur du bist, bevor du ihn für alle einschaltest.
:::

## Einen Workflow ändern

Ändere die Schritte und wähle **Speichern**; neue Läufe verwenden die neue Fassung. Der Auslöser lässt sich nur in einem Entwurf ändern: Wähle **Zum Entwurf machen**, ändere ihn, speichere und veröffentliche erneut.

## Nachsehen, was passiert ist

**Läufe** im Editor zeigt den Verlauf: wann, wer, in welchem Channel und was aus jedem Schritt wurde. Ein Lauf, der auf eine Antwort wartet, verlinkt seine Nachricht. Was gesendet wurde, steht dort nie.

- **Fehlgeschlagen** nennt den Schritt und den Grund, etwa dass der Bot dem Channel nicht mehr angehört.
- **Abbrechen** beendet einen Lauf, der noch nicht fertig ist. Was er getan hat, bleibt.
- Läufe verschwinden 30 Tage nach ihrem Ende.

Schlagen 20 Läufe hintereinander fehl, schaltet Nacho den Workflow ab. Behebe die Ursache und veröffentliche ihn erneut.

## Einen Workflow weitergeben

Hinter den drei Punkten eines Workflows liegen **Duplizieren** und **Exportieren**. Die exportierte Datei lässt sich in einem anderen Space mit **Neuer Workflow** → **Einer Datei** einlesen. Sie wird ein Entwurf ohne Channels, und der Editor markiert, was neu zu wählen ist.

:::caution
Ein Workflow von jemand anderem kann, was er liest, an dessen System schicken. Prüfe vor dem Veröffentlichen die Adressen, die die Vorschau unter **Ruft auf** nennt.
:::

## Ausschalten oder entfernen

**Ausschalten** beendet den Workflow in einem Channel. Der Bot bleibt dort; entferne ihn im Menü des Channels unter **Mitglieder**, wenn er nicht mehr gebraucht wird. **Workflow entfernen** beendet ihn überall und bricht offene Läufe ab. Was er geschrieben hat, bleibt.

## Verwandte Seiten

- [Workflow-Referenz](./workflow-reference.md): alle Auslöser, Schritte, Variablen und Grenzen
- [Webhooks](./webhooks.md): einfacher, wenn ein anderes System nur schreiben soll
