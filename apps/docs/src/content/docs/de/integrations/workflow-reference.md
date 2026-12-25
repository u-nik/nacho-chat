---
title: Workflow-Referenz
description: Alle Auslöser, Schritte, Bedingungen, Variablen, Zustände und Grenzen von Workflows zum Nachschlagen.
---

Wie du einen Workflow baust, steht unter [Einen Workflow bauen](./workflows.md). Diese Seite listet auf, was es gibt.

## Auslöser

Den Auslöser legst du unter **Auslöser** fest. Er lässt sich nur ändern, solange der Workflow ein Entwurf ist.

| Auslöser | Startet, wenn | Gut zu wissen |
| --- | --- | --- |
| **Von Hand** | jemand ihn über den Blitz am Eingabefeld wählt | Nicht in Threads und Direktnachrichten |
| **Nachricht mit Stichwort** | eine Person eine Nachricht mit einem von bis zu 10 Stichwörtern schreibt | Groß- und Kleinschreibung zählen nicht; ein Stichwort zählt auch mitten im Wort. Bearbeiten startet nichts. Eine Antwort zählt nur mit **Antworten in Threads zählen auch** oder wenn sie auch an den Channel ging. |
| **Reaktion** | eine Person mit dem gewählten Emoji reagiert | Jeder Hautton zählt, einmal je Person und Nachricht |
| **Jemand kommt dazu** | eine Person in den Channel kommt, egal auf welchem Weg | Im Haupt-Channel begrüßt er alle, die neu im Space sind |
| **Von einem Webhook** | ein anderes System die Adresse des Workflows aufruft | Siehe [Von einem anderen System starten](#von-einem-anderen-system-starten) |
| **Nach Zeitplan** | die gewählte Zeit gekommen ist, in jedem Channel, in dem er eingeschaltet ist | Einmal, täglich, wöchentlich oder monatlich |

Nachrichten und Reaktionen von Bots starten nie einen Workflow. So können sich Workflows nicht gegenseitig im Kreis auslösen.

### Zeitpläne

- Es gilt die Zeitzone, die unter **Allgemein** eingestellt ist.
- Bei **Jeden Monat** laufen die Tage 29 bis 31 in kürzeren Monaten am letzten Tag. **Letzter Tag** tut das immer.
- Eine Zeit, die ausfiel, weil der Server nicht lief, wird einmal nachgeholt, sobald er wieder da ist.

## Schritte

Schritte laufen nacheinander ab. Ein Workflow hat 1 bis 50 davon. Ihre Reihenfolge änderst du im Menü eines Schritts mit **Nach oben**, **Nach unten** und **Verschieben nach …**.

| Schritt | Was er tut | Grenzen |
| --- | --- | --- |
| **Nachricht senden** | Schreibt als der Bot | 10.000 Zeichen |
| **Nachricht mit Buttons senden** | Fragt und wartet auf die erste Wahl | 1 bis 5 Buttons; 1 Stunde bis 30 Tage offen, ohne Angabe 7 Tage |
| **Antworten in einem Formular sammeln** | Sammelt Antworten, beim Start oder über eine Nachricht mit Button | 1 bis 20 Felder |
| **Warten** | Hält den Lauf an | 1 Minute bis 30 Tage |
| **Nur weiter, wenn** | Beendet den Lauf hier, wenn eine Bedingung nicht zutrifft | 1 bis 5 Bedingungen, alle müssen zutreffen |
| **Verzweigen** | Nimmt einen von mehreren Wegen oder **Sonst** | 2 bis 5 Zweige; ein Zweig darf noch eine Ebene enthalten |
| **Auf die Nachricht reagieren** | Setzt ein Emoji an die Nachricht, die den Lauf gestartet hat | Nur bei Auslösern mit Nachricht |
| **Zu einem Channel hinzufügen** | Fügt ein Mitglied zu einem Channel hinzu | Keine Gäste |
| **Web-Request senden** | Ruft ein anderes System auf und kann dessen Antwort verwenden | Höchstens 5 je Workflow |

### Wohin eine Nachricht geht

Unter **Senden an** wählst du:

- **Den Channel, in dem der Lauf startet**
- **In den Thread der Nachricht**, bei Auslösern mit Nachricht
- **Einen anderen Channel**; der Bot betritt ihn beim Veröffentlichen
- **Ein Mitglied, als Direktnachricht**
- eine Variable, die ein Mitglied oder einen Channel enthält, etwa die Person, die den Lauf gestartet hat

### Wer antworten darf

Bei Buttons bietet **Wer wählen darf** die Möglichkeiten **Alle in der Unterhaltung**, **Wer den Lauf gestartet hat** und **Bestimmte Mitglieder** (höchstens 20). Formulare haben dieselbe Wahl unter **Wer es ausfüllen darf**. In einer Direktnachricht ist es immer die Person, an die sie geht.

Ist die Zeit unter **Offen für** vorbei, nehmen Buttons und Formulare nichts mehr an, und der Lauf endet als **Abgelaufen**.

### Feldarten eines Formulars

| Art | Antwort |
| --- | --- |
| **Text** | Eine Zeile, bis zu 200 Zeichen |
| **Langer Text** | Mehrere Zeilen, bis zu 3.000 Zeichen |
| **Auswahl** | Eine von 2 bis 50 Optionen |
| **Kontrollkästchen** | `yes` oder `no` |
| **Datum** | Ein Tag, etwa `2026-12-24` |
| **Mitglied** | Ein Mitglied des Space |
| **Channel** | Ein Channel, den die Person sieht |

### Bedingungen

**Nur weiter, wenn** und **Verzweigen** vergleichen eine Variable mit einem Wert, den du einträgst.

| Variable enthält | Vergleiche |
| --- | --- |
| einen Text | **ist gleich**, **ist nicht gleich**, **enthält**, **enthält nicht**, **beginnt mit**, **endet mit**, **ist leer**, **ist nicht leer** |
| ein Mitglied oder einen Channel | **ist**, **ist nicht** |

Bei Texten zählt Groß- und Kleinschreibung nicht. Bei einer Verzweigung läuft der erste Zweig, dessen Bedingungen alle zutreffen. Danach geht der Lauf mit dem Schritt dahinter weiter.

## Variablen

Eine Variable setzt du mit **Variable einfügen** in einen Text oder tippst sie: `{{trigger.member}}`. Zwei geschweifte Klammern als Text schreibst du mit `\{{`.

### Aus dem Auslöser

| Variable | Enthält | Verfügbar bei |
| --- | --- | --- |
| `{{workflow.name}}` | Name des Workflows | allen |
| `{{trigger.channel}}` | Channel des Laufs | allen |
| `{{trigger.time}}` | Start des Laufs, bei einem Zeitplan die geplante Zeit | allen |
| `{{trigger.member}}` | Wer ihn gestartet hat: geklickt, geschrieben, reagiert oder dazugekommen | von Hand, Nachricht, Reaktion, Dazukommen |
| `{{trigger.message.text}}` | Text der Nachricht | Nachricht, Reaktion |
| `{{trigger.message.link}}` | Link zur Nachricht | Nachricht, Reaktion |
| `{{trigger.message.author}}` | Wer die Nachricht geschrieben hat | Reaktion |
| `{{trigger.emoji}}` | Das Emoji | Reaktion |
| `{{trigger.data.<key>}}` | Eine Variable des Aufrufs | Webhook |

### Aus früheren Schritten

Ein Schritt, der etwas liefert, hat einen **Schlüssel**. Er benennt die Variablen für die Schritte danach. Mit dem Schlüssel `request`:

| Variable | Enthält | Aus |
| --- | --- | --- |
| `{{steps.request.button}}` | Beschriftung des gewählten Buttons | Nachricht mit Buttons |
| `{{steps.request.member}}` | Wer gewählt oder das Formular ausgefüllt hat | Nachricht mit Buttons, Formular |
| `{{steps.request.<field>}}` | Die Antwort im Feld mit diesem Schlüssel | Formular |
| `{{steps.request.<output>}}` | Eine Ausgabe der Antwort | Web-Request |

Was ein Schritt in einem Zweig liefert, ist hinter der Verzweigung nicht verfügbar.

### Wie Variablen geschrieben werden

- Ein Mitglied wird erwähnt und bekommt eine Benachrichtigung.
- Ein Channel wird zu einem Link auf ihn.
- Eine Zeit steht in der Zeitzone des Workflows.
- Ein Text erwähnt niemanden, auch wenn er `@channel` oder einen Namen enthält.

Für `@channel` und `@here` im Text eines Schritts selbst schaltest du **Darf alle ansprechen** ein.

## Von einem anderen System starten

Mit dem Auslöser **Von einem Webhook** bekommt jeder Channel, in dem du den Workflow einschaltest, eine eigene Adresse. Sie wird einmal angezeigt.

1. Lege unter **Variablen** fest, was der Aufruf übergibt: einen Schlüssel, einen Typ und ob er **Pflicht** ist. Höchstens 20.
2. Veröffentliche den Workflow und schalte ihn in einem Channel ein.
3. Kopiere die Adresse und hinterlege sie im anderen System.

```sh
curl --request POST "$NACHO_WORKFLOW_URL" \
  --header 'Content-Type: application/json' \
  --data '{"title": "Build 128 fehlgeschlagen", "owner": "anna@example.com"}'
```

Der Inhalt ist ein JSON-Objekt, dessen Werte Texte sind. Mitglieder und Channels gibst du mit ihrer ID an, den Typ **Mitglied (per E-Mail-Adresse)** mit einer Adresse. Die Antwort ist `202` mit der ID des Laufs.

| Antwort | Bedeutung |
| --- | --- |
| `202` | Der Lauf ist gestartet |
| `400 invalid_request` | Eine Pflichtvariable fehlt oder ein Wert hat die falsche Form; `fields` nennt sie |
| `404 not_found` | Falsche oder ersetzte Adresse, oder der Workflow läuft in diesem Channel nicht |
| `409 conversation_archived` | Der Channel ist archiviert |
| `429 rate_limited` | Zu viele Aufrufe; warte die Sekunden aus `Retry-After` |
| `503 temporarily_unavailable` | Nacho kann ihn gerade nicht starten, etwa während einer Aktualisierung; versuche es nach den Sekunden aus `Retry-After` noch einmal |

Mit dem Header `Idempotency-Key` liefert ein wiederholter Aufruf den Lauf des ersten und startet keinen zweiten.

Gerät die Adresse in falsche Hände, wähle **Neue Adresse** neben dem Channel. Die alte gilt sofort nicht mehr.

## Einen Web-Request senden

Der Schritt schickt einen signierten `POST` mit JSON an eine Adresse von euch:

```json
{
  "workflow": { "id": "…", "name": "Urlaub beantragen" },
  "run": { "id": "…", "startedAt": "2026-12-14T08:30:00Z" },
  "step": { "id": "…" },
  "space": { "id": "…" },
  "conversation": { "id": "…" },
  "data": { "from": "2026-12-21", "to": "2026-12-23" }
}
```

- **Daten** nimmt bis zu 20 eigene Felder auf, jedes mit einem Schlüssel und einem Text mit Variablen.
- **Ausgaben** nennt bis zu 10 Schlüssel, die Nacho aus einer JSON-Antwort liest. Sie werden zu Variablen der Schritte danach.
- Die Adresse hat 5 Sekunden Zeit, mit einem Status von 200 bis 299 zu antworten. Nach einer Zeitüberschreitung, einer abgebrochenen Verbindung, `429` oder einem Status ab 500 versucht Nacho es innerhalb von etwa einer Minute noch dreimal. Bei jeder anderen Antwort schlägt der Lauf fehl.
- Ein Space sendet bis zu 60 Web-Requests pro Minute; weitere warten.
- Wegen der Wiederholungen kann derselbe Aufruf mehrmals ankommen. Du erkennst ihn an `run.id` und `step.id`.

Jeder Aufruf ist mit dem Secret des Workflows signiert. Es wird angezeigt, wenn du den ersten Web-Request speicherst; **Neues Secret** ersetzt es. Wie du die Signatur prüfst: [Die Signatur prüfen](./custom-commands.md#die-signatur-prüfen).

## Zustände eines Laufs

| Zustand | Bedeutung |
| --- | --- |
| **Wartet auf Start** | Beginnt gleich |
| **Läuft** | Arbeitet seine Schritte ab |
| **Wartet** | Wartet auf eine Antwort oder bis zu einer Zeit |
| **Erfolgreich** | Alle Schritte sind erledigt |
| **Angehalten** | Eine Bedingung traf nicht zu |
| **Abgelaufen** | Niemand hat rechtzeitig geantwortet |
| **Abgebrochen** | Jemand hat ihn abgebrochen, oder die Nachricht, auf die er wartete, wurde gelöscht |
| **Fehlgeschlagen** | Ein Schritt ließ sich nicht ausführen; der Lauf nennt den Grund |

## Wenn ein Workflow nicht läuft

Die Liste und der Editor zeigen **Läuft nicht** mit dem Grund:

- Er ist noch ein Entwurf.
- Nacho hat ihn nach 20 fehlgeschlagenen Läufen hintereinander abgeschaltet. Veröffentliche ihn erneut.
- Sein Bot wurde aus dem Space entfernt. Der Workflow ist nicht mehr zu gebrauchen; lege ihn neu an.
- Sein Bot ist nicht mehr im Channel. Füge ihn wieder hinzu.
- Der Channel ist archiviert.
- Er sendet Web-Requests, und die Betreiber haben ausgehende Aufrufe ausgeschaltet.
- Er braucht eine neuere Version von Nacho. Er bleibt, wie er ist, bis der Server aktualisiert ist.

## Grenzen

| Was | Höchstens |
| --- | --- |
| Workflows je Space | 50 |
| Schritte je Workflow | 50 |
| Channels je Workflow | 25 |
| Workflows je Channel | 20 |
| Exportierte Datei | 256 KB |
| Verlauf der Läufe | 30 Tage nach dem Ende |
