---
name: nacho-review
description: Prüft eine Änderung vor dem PR in drei Durchgängen (Logik, Kontext, Zuschnitt) gegen die Fehlermuster, die Reviewer in diesem Repository bisher bemängelt haben. Nutzen vor jedem PR und nach dem Beheben von Review-Findings. Aufruf /nacho-review [Basis-Branch | PR-Nummer | Pfad]
---

# nacho-review

Wer den Code geschrieben hat, prüft ihn nicht selbst: Ein Subagent mit frischem Kontext bekommt diesen
Skill und die Basis, nicht die eigene Einschätzung. Die drei Durchgänge nacheinander, in dieser
Reihenfolge; bei großen Änderungen je Durchgang ein Subagent.

```sh
git fetch -q origin
BASE=$(git merge-base origin/main HEAD)
git diff --stat "$BASE"
```

## 1. Logik

Ohne Prüfliste. Den Diff ganz lesen und jede neue oder geänderte Funktion durchspielen:

- Jede Variante der Eingabe durch jeden Zweig. Welcher läuft über null Zeilen und meldet Erfolg, welcher
  kehrt still zurück?
- Jeder gesetzte Zustand bis zu der Stelle, die ihn zurücksetzt. Fehlt sie bei Fehler, Abbruch, zweitem
  Aufruf, Tastenkürzel während einer laufenden Aktion, Wechsel von Space oder Konversation?
- Jeder Wert, der vor einer Sperre oder einem `await` gelesen wird: Gilt er danach noch?
- Jedes Event doppelt, verspätet, in anderer Reihenfolge oder gar nicht: Stimmt der Zustand danach, und
  holt die Neuverbindung ihn ein?
- Was sieht der Nutzer im Fehlerfall, und kann er weiterarbeiten?

## 2. Kontext

Je geänderter Einheit (Route, Service-Methode, Abfrage, Job, Event, Hook, Komponente):

- **Nachbar.** Den Code öffnen, der dasselbe für eine andere Ressource, einen anderen Einstieg (Route,
  Slash-Command, Job) oder denselben Datensatz macht. Auflisten, was er tut: Space-Transaktion, Sperre und
  Reihenfolge, Rechte, Validierung, Fehlercodes, `If-Match`, Rate Limit, Event nach dem Commit,
  Audit-Eintrag, Rückfrage, Invalidierung, Test mit fremdem Space. Was im neuen Code fehlt, ist ein
  Kandidat.
- **Vorhandenes.** Gibt es die neue Funktion, Konstante, den Parser schon? Nach dem Konzept suchen.
- **Verwender.** Wer nutzt das geänderte Symbol oder Format noch: Tests, Doku, Web-Client, Pods des
  vorigen Release, offene Tabs mit altem Client?
- **Spezifikation.** `docs/spezifikation.md` und die `AGENTS.md` lesen, nicht aus dem Namen schließen.
  Weicht die Änderung ab, ohne die Spezifikation im selben Commit zu ändern?

Danach `muster.md` gegen den Diff halten.

## 3. Zuschnitt

Zuerst auflisten, was der PR dauerhaft neu einführt (Tabelle, Job, Route, Event, Subject, Recht,
Abhängigkeit, Zustand, Kopplung, Konvention). Zu jedem Eintrag: Wer hält das heute schon, was kostet es im
Betrieb, wie klein wäre die Lösung ohne ihn? Dann:

- Gehört es in `api`, `realtime` oder `worker`? In die Anwendung, nach Keycloak oder in den Chart? In den
  Server oder in den Client?
- Ursache behoben oder Logik um einen Fehler herum gebaut?
- Löst ein vorhandener Baustein dasselbe (Job-Warteschlange, Rechteschicht, Space-Transaktion,
  `lib/realtime/`, Fehlerkatalog)?
- Größer als die Aufgabe? Neue Sprache, neues Binary, neue Abhängigkeit, neuer Datenspeicher ohne
  Entscheidung?
- Wird nebenbei etwas Grundsätzliches entschieden (Rechte, Mandantentrennung, Datenhaltung, neue
  Konvention)?
- Geteilte Datei (gemeinsame Go-Pakete, `lib/api/`, `lib/realtime/`, `components/ui/`): Was weiß sie jetzt
  über einen einzelnen Fachbereich? Passt jedes neue Feld zum Namen seines Typs? Hat ein Wert (`null`,
  leer) eine zweite Bedeutung bekommen?
- Mischt der PR Fix, Umbau und neue Funktion? Heißen die Dinge wie in Datenbank, API und Spezifikation?

## Ausgabe

Ein Finding bleibt nur mit Ort (`datei:zeile`), Szenario (konkrete Eingabe, falsches Ergebnis) und Beleg
(Zeilen, Nachbarstelle, Regel oder Gegenprobe). Zuschnitt zuerst, dann nach Schwere:

```
[blockiert | sollte | Hinweis] datei:zeile — Kurzfassung
Szenario: …
Beleg: …
```

Kein Finding: Tests für nur verschobenen Code, Expand/Contract für etwas, das noch in keinem Release stand,
Laufzeitbehauptung ohne Messung, Stil ohne Folge. Am Ende „Nicht geprüft: …“.

Nach dem Beheben den Diff der Korrektur erneut durch 1 und 2 schicken und dasselbe Muster an den
Schwesterstellen suchen. Verwerfen nur mit Gegenprobe.
