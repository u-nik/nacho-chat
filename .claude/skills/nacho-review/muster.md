# Muster

Was Reviewer wiederholt bemängelt haben, trotz Regel in `AGENTS.md`. Der Startbestand stammt aus `sl-review` von
`storelogix-v2-poc`: übernommen ist, was nicht an Oracle, Kotlin oder dem Altsystem hängt, ohne die dortigen
Beispiel-PRs. Bemängelt ein Mensch in diesem Repository etwas Neues, kommt eine Zeile dazu, mit PR in Klammern.

## Überall

- Prüfung und Schreiben nicht in einer Transaktion unter einer Sperre; nach dem Warten nicht neu gelesen;
  Benachrichtigung oder Event vor dem Commit
- Neue Route, neues Feld, neuer Header oder neues Event im selben Release vom Web-Client genutzt; gespeichertes
  Format nicht rückwärts lesbar
- Migrationsversion nicht über der neuesten auf `main` oder in zwei offenen PRs gleich
- Fehler, `null` oder Unbekanntes als „leer“ oder „in Ordnung“ behandelt; gesendeter Wert weder gespeichert noch
  abgelehnt
- Recht und Vorabprüfungen nach dem ersten Seiteneffekt (Zeile schreiben, Job eintragen, Event senden)
- Nur der Normalfall: derselbe Schlüssel zweimal, leer, Mengen der Zielwerte statt Testdaten
- Test wird nicht rot ohne die Änderung, kann leer bestehen, trägt alten Code als Orakel
- Doku, Kommentar oder PR-Text verspricht mehr als der Code

## Backend

- Schreibroute eines Einstellungsformulars ohne `If-Match`
- `openapi.yaml` nicht gelesen: nullable Parameter als Pflicht, Fehlercode fehlt in `x-error-codes`
- Job ohne Timeout, Log je Takt, Laufdaten ohne Aufbewahrungsfrist
- Lange Arbeit synchron im API-Pod statt als Job mit Status

## Frontend

- Eine Seite fester Größe als ganze Liste benutzt und im Browser gefiltert, statt alle Seiten zu laden oder
  serverseitig zu filtern
- Entwurf aus dem Cache, ETag aus frischem Abruf; `If-Match` ohne Wert nach gescheitertem Laden
- Dialog oder Sheet ohne Schutz ungespeicherter Eingaben; Löschen ohne Rückfrage
- Aktion nur bis `isPending` gesperrt, nicht bis nach der Invalidierung; Tastenkürzel nicht mitgesperrt
- `Number()` ohne Prüfung: NaN wird `null`, und `null` hat an der Route eine Bedeutung
- Invalidierung vergisst, was die Aktion nebenbei ändert (Zähler, Konversationsliste, Thread)
- Zustand bleibt nach Schließen oder Kontextwechsel stehen; Sheet ohne Reset
- Erstfehler einer Abfrage nicht angezeigt, `?? []` davor
- Reine Logik oder Fachtyp in `use-*.ts`; Bereichswissen im generischen Client; Daten-Hook mit UI-Settern
- UI hängt am falschen Recht; rechtebedingtes `null` als leer gedeutet und gelöscht
- JSDoc und mehrzeilige Kommentare

## Betrieb

- Neue Variable nicht bis zur richtigen Rolle im Chart und in die lokalen Values durchgereicht
- Alter und neuer Worker gleichzeitig; Wartezeit hängt an einer anderen, die sich geändert hat
- Test für fremden Space, 412, 409 und 201 mit `Location` fehlt
