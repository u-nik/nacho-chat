# AGENTS.md

Leitfaden für KI-Agenten, die in diesem Repository arbeiten. Vorbild sind die Regeln aus `storelogix-v2-poc`.

Stand: Die Meilensteine M0 (Fundament), M1 (Accounts, Spaces, Einladungen, Mandantentrennung), M2 (Channels,
Direktnachrichten, Nachrichten in Echtzeit, Lesestand), M3 (Threads, Reactions, Mentions, Slash-Commands,
Tipp-Anzeige, Presence) und M4 (Dateien, Suche, Benachrichtigungen, Avatar und Icon als Bild) sind umgesetzt. Alle
Regeln hier gelten damit; was erst M5 bringt (Virenscan, Rate Limits, Sicherung, NetworkPolicies), steht in
`docs/specification.md`, Abschnitt 9.

## Ziel und Architektur

Nacho („Not another chat, obviously“) ist eine mandantenfähige Chat-Plattform, betrieben als kommerzielles SaaS. Was
gebaut wird und wie, steht in `docs/specification.md`; sie ist verbindlich. Weicht eine Änderung davon ab, wird die
Spezifikation im selben Commit angepasst.

Kurzfassung: ein Go-Programm mit den Rollen `api`, `realtime` und `worker`, ein React-Client, PostgreSQL für alles
Dauerhafte, NATS für die Verteilung von Events, Keycloak für die Anmeldung, S3-Objektspeicher für Dateien. Lokal und in
Produktion läuft dasselbe Helm-Chart auf Kubernetes.

Regeln für den Web-Client stehen in `apps/web/AGENTS.md` und sind für jede Änderung dort verbindlich.

## Verzeichnisse

Im Root liegen nur diese Ordner und die Dateien, die von dort aus starten (`Taskfile.yml`, README, AGENTS.md,
CLAUDE.md, `.dockerignore`). Neues kommt in den passenden Ordner, nicht in den Root.

- `apps/`: alles, was ausgeliefert wird: `server`, `web`, `keycloak`.
- `.infra/`: Helm-Chart. ArgoCD erwartet ihn unter diesem Pfad.
- `dev/`: nur für die lokale Entwicklung, nie in Produktion: kind-Konfiguration, Werte und Skripte für den lokalen
  Cluster. `dev/.local/` hält, was dabei entsteht (Kubeconfig, Zertifikate), und wird nicht committet.
- `tests/`: Tests gegen den ganzen laufenden Stack; die Browser-Tests liegen in `tests/e2e/`.
- `docs/`: Spezifikation und Fachdoku.
- `.claude/skills/nacho-review/`: der Review-Skill dieses Repositorys.
- `.github/`: CI.

## Konfiguration und Secrets

- Zugangsdaten niemals in Code, Chart, Doku, Logs oder Tests eintragen oder ausgeben. Bei Prüfungen nur melden, ob
  ein Wert gesetzt ist. Lokale Entwicklungswerte in `dev/` sind keine Zugangsdaten und gelten nur im kind-Cluster.
- Jede Rolle liest ihre Konfiguration an genau einer Stelle und prüft sie beim Start.
- Ein Image dient jeder Umgebung; Unterschiede stehen in Values-Dateien und Laufzeitkonfiguration, nie im Build.

## Entwicklung und Verifikation

- `task up` startet den lokalen Cluster, `task deploy` baut und rollt eine Änderung dorthin aus, `task web` startet
  den Vite-Server mit Hot Reload dagegen, `task down` löscht den Cluster. Alle Aufgaben zeigt `task --list`.
- Vor jedem Abschluss `task check`; bei laufendem Cluster zusätzlich `task deploy` und `task test:e2e`. Wer Go-Code
  ändert, der PostgreSQL oder NATS anspricht, lässt außerdem `task test:integration` laufen (braucht Docker). Wer
  NetworkPolicies, die Sicherung oder ihre Skripte ändert, lässt `task test:network` und `task test:restore`
  laufen; die CI tut beides. Alles davon ist Teil der Definition of Done.
- Go-Tests, die PostgreSQL oder NATS brauchen, tragen das Build-Tag `integration` und holen sich beides aus
  `internal/testenv`; alle anderen laufen ohne Dienste mit `go test ./...`.
- Ändert sich die API, wird `apps/server/openapi/openapi.yaml` mit committet und der erzeugte Code auf beiden Seiten
  neu erzeugt: `task server:generate` und in `apps/web` `npm run api:generate`. Dasselbe gilt für SQL unter
  `apps/server/internal/db/`: `task server:generate` erzeugt den Go-Code dazu. `task check` schlägt fehl, wenn
  Erzeugtes nicht zur Quelle passt.
- Cluster-Operationen außerhalb des lokalen kind-Clusters (`helm`, `kubectl delete` usw.) nur auf ausdrückliche
  Aufforderung.

## Reifegrad

Backend und Web-Client werden nach Produktionsmaßstab gebaut:

- Eine Änderung ist fertig, wenn sie getestet, typsicher, fehlerbehandelt und dokumentiert ist. Eine Änderung ohne
  Test ist unfertig, nicht schnell.
- Fehler werden behandelt, nicht geschluckt: kein ignorierter `err`, kein leerer `catch`, kein `any`.
- Eingaben an der HTTP- und WebSocket-Grenze werden auf Format, Länge und Wertebereich geprüft.
- Logs und Traces enthalten keine Zugangsdaten, Tokens, Nachrichteninhalte oder personenbezogenen Daten.
- Jeder Bugfix bringt einen Regressionstest mit.
- Jeder Endpunkt, der Daten eines Space liest oder schreibt, bekommt einen Test, der den Zugriff aus einem fremden
  Space versucht.

## Review

Vor jedem PR und nach dem Beheben von Review-Findings läuft der Skill `nacho-review`
(`.claude/skills/nacho-review/SKILL.md`), übertragen aus `sl-review` von Storelogix:

- Drei Durchgänge nacheinander: Logik, Kontext, Zuschnitt.
- Wer den Code geschrieben hat, prüft ihn nicht selbst: Ein Subagent mit frischem Kontext bekommt den Skill und die
  Basis, nicht die eigene Einschätzung.
- Ein Finding zählt nur mit Ort, Szenario und Beleg.
- Bemängelt ein Mensch etwas Neues, kommt eine Zeile in `.claude/skills/nacho-review/patterns.md`.

## Arbeitsregeln

- Commit-Messages nach Conventional Commits (`typ(scope): Beschreibung`). Ein Breaking Change der API braucht den
  Footer `BREAKING CHANGE: …` oder `!` im Header.
- Committe immer mit `git commit --no-gpg-sign`. Signiert wird erst beim Review durch einen Menschen.
- Dokumentation auf Deutsch; Code, Bezeichner und Commit-Typen englisch.
- Bestehende Struktur und Versionen beibehalten; neue Abhängigkeiten und neue Bausteine im Cluster nur mit
  Entscheidung in der Spezifikation (jede direkt eingebundene Bibliothek steht mit Begründung in Abschnitt 6 oder,
  für den Web-Client, in 5.12).
- Keine destruktiven Git-Befehle ohne ausdrückliche Aufforderung. Der lokale kind-Cluster und seine Daten sind
  wegwerfbar.
- SQL verwendet Parameter. Benutzereingaben und Token-Inhalte stehen nie in SQL-Strings.
- Jeder Datenbankzugriff auf Mandantendaten läuft in einer Transaktion, die Space und Account setzt. Solche
  Transaktionen öffnet nur `internal/tenant`: `InSpace` für alles, was ein Mitglied in einem Space tut (prüft die
  Mitgliedschaft), `AsAccount` für das, was ein Account über Spaces hinweg sieht. Die übrigen Türen (`Enter`,
  `InSpaceAsSystem`, `Unbound`, `PresentInvitationToken`) prüfen keine Mitgliedschaft; ein Test führt die Liste
  ihrer Aufrufer, und ein neuer Aufrufer braucht dort eine Zeile und im Review eine Begründung. Ebenso führt er
  (`openings`) die Aufrufer von `InSpace` mit `tenant.OwnPart`, das jedes Mitglied nur lesend in einen gelöschten
  Space lässt: Was dort gelesen wird, muss dem Mitglied gehören. Der Datenbanknutzer der Anwendung darf Row-Level
  Security nicht umgehen; Migrationen laufen unter einem eigenen Nutzer.
- Was Mitglieder, Rollen, Einladungen oder die Löschung eines Space ändert, ruft zuerst `Scope.Lock` und prüft
  Rechte erst danach. Dasselbe gilt für alles, was ändert, wer einer Konversation angehört oder was für ein
  Channel sie ist. Sperren immer in der Reihenfolge Account, Space, Konversation, dann Mitglied, Einladung oder
  Nachricht. Senden, Bearbeiten und Löschen einer Nachricht sperren nur die Konversation, damit ein belebter
  Channel den Space nicht aufhält. Eine Reaction sperrt nur ihre Nachricht und liest Mitgliedschaft und Archiv
  ohne Sperre: Sie kann ein gleichzeitiges Archivieren oder Entfernen um einen Augenblick überleben, mehr nicht.
  Wer mehrere Konversationen braucht, sperrt sie in der Reihenfolge ihrer ID und
  alle, bevor er ein Mitglied sperrt. Ein Mitglied wird mit `for no key update` gesperrt: Wer gerade schreibt,
  verweist auf seine Zeile und darf darauf nicht warten. Ein Job, der über alle Spaces aufräumt, sperrt keinen Space: Er übergeht
  Zeilen, die jemand hält (`for update skip locked`), und prüft seine Bedingung an der gesperrten Zeile.
  Die Jobs des Suchindex sperren Nachrichten ohne ihre Konversation, mehrere zugleich in der Reihenfolge ihrer
  ID und mit `for no key update`. Das geht, weil Bearbeiten und Löschen je nur eine Nachricht sperren: Ein Kreis,
  in dem beide aufeinander warten, entsteht so nicht.
  Wer Zeilen anlegt, die auf Konversation und Nachricht verweisen, ohne sie zu ändern (Benachrichtigungen), hält
  beide in dieser Reihenfolge mit `for key share` fest: Das zeigt, ob es sie noch gibt, und hält nur auf, wer
  sie mit `for update` sperrt. Das Senden sperrt die Konversation so und wartet deshalb, bis eine solche kurze
  Transaktion endet, wie sie umgekehrt auf das Senden wartet; gegenseitig warten beide nie. Danach hält sie die
  Mitgliedschaften der Benachrichtigten mit `for share` fest und wartet so auf ein Entfernen, das gerade läuft.
  Das geht, weil kein Weg mehr als ein Mitglied sperrt und keiner erst nach einem Mitglied eine Konversation
  oder Nachricht mit `for update` sperrt. Eindeutige Jobs
  (`UniqueOpts`) trägt eine Transaktion nach ihrem Schlüssel sortiert und in einer Anweisung ein
  (`InsertManyTx`): Das Eintragen sperrt den Job, der schon dafür steht.
- Die Fachpakete (`internal/spaces`, `internal/accounts`, `internal/chat`) prüfen Rechte und Eingaben und geben die
  Typen der API-Beschreibung zurück; die Handler in `internal/api` übersetzen nur zwischen HTTP und diesen
  Aufrufen. `internal/spaces` ruft `internal/chat` für das, was Konversationen bei einem Eintritt oder Austritt
  folgen lässt, nie umgekehrt.
- Ein Slash-Command ist ein zweiter Weg zu einer Aktion, die es schon gibt: `internal/commands` ruft dafür den
  Einstieg des Fachpakets, dem die Aktion gehört, und fasst die Datenbank nicht selbst an. Ein Command prüft
  nichts, was die Route dazu nicht auch prüft, und umgeht nichts davon. Eine Ausnahme: Was einen Channel ändert
  (`/topic`, `/rename`, `/archive`), liest dessen Version selbst und gibt sie als `If-Match` weiter. Ein Command
  sagt, was gelten soll, nicht, was sich an einem gesehenen Stand ändert; das letzte Wort gewinnt.
- Jede mandantenbezogene Tabelle trägt `space_id` als Teil ihrer Schlüssel und Fremdschlüssel.
- Events werden erst nach dem Commit veröffentlicht: Die Transaktion sammelt sie (`Scope.Emit`), `internal/tenant`
  gibt sie danach an NATS, und nur dieses Paket hält den Publisher. Folgeaktionen sind Jobs, die in derselben
  Transaktion wie die Änderung eingetragen werden.
- Flüchtiges gehört zu keiner Transaktion und geht einen eigenen Weg: Tipp-Signale und den Status der Mitglieder
  (Presence) veröffentlicht `internal/realtime` selbst über `events.Listener.Publish`, auf Subjects, die sonst
  niemand beschreibt (`typ.`, `pres.`). Es wird nirgends gespeichert außer im Schlüssel-Wert-Speicher von NATS,
  der im Arbeitsspeicher liegt und nach einer Minute vergisst; in die Datenbank schreibt `realtime` nie. Was ein
  Browser über die Verbindung meldet (`…Signal` in der API-Beschreibung), ändert keine Daten, wird nie mit
  einem Fehler beantwortet und gilt nur, soweit die Verbindung es nach dem letzten Abgleich mit der Datenbank
  darf: Tippen und Zuhören nur in Konversationen, die sie hört, Status nur von Mitgliedern eigener Spaces. Ein
  neues Signal braucht eine Grenze für Größe und Häufigkeit; löst es Arbeit außerhalb des Pods aus (Abfragen im
  Speicher, ein Signal an andere), eine eigene, engere als die der Verbindung. Ein Fehler des Speichers hält nur
  auf, was den Speicher braucht, und ein abgebrochener Aufruf ist kein Fehler des Speichers.
- Ein Event trägt keine Daten, nur den Hinweis, was der Client neu lädt; die Daten kommen über REST mit dessen
  Rechteprüfung. Ausgenommen sind eine Nachricht und der eigene Lesestand: Beide gehen nur an Subjects, deren
  Hörer sie ohnehin lesen dürfen. Ausgenommen ist auch das Flüchtige, zu dem es nichts zu laden gibt (`typing`,
  `presence`): Es nennt nur Mitglied, Namen und Status. Was an einen ganzen Space geht, lässt jeden seiner Browser nachladen: Dorthin
  gehört nur, was den ganzen Space betrifft, nicht was sich in einer Konversation bewegt. Subjects baut nur
  `internal/events`. Was Verbindungen an andere Subjects
  hängt (`conversations.changed`, `memberships.changed`), ist das letzte Event einer Änderung, wenn jemand
  dazukommt, und das erste, wenn jemand geht: Wer dazukommt, hört schon zu, wenn sein Browser nachlädt; wer geht,
  hört nichts mehr von dem, was sein Abgang auslöst. Wer ein Event hört, steht in der API-Beschreibung am Schema
  des Events und in der Spezifikation (5.8).
- Keycloak bekommt kein User-Storage-SPI und keinen eigenen Java-Code. Fremde Erweiterungen im Image nur mit
  Entscheidung in der Spezifikation, mit fester Version und Prüfsumme im Dockerfile. Das Theme setzt Farben und
  Texte; eine Vorlage von Keycloak kopiert es nur, wenn die Spezifikation sie nennt (5.3). Realm-Änderungen gehören
  in den Chart und werden von keycloak-config-cli eingespielt. E-Mail-Adresse, Passwort und zweite Faktoren hält nur
  Keycloak; die Anwendung speichert davon nur die Kopie der E-Mail-Adresse.
- Den Space einer Anfrage bestimmt genau eine Funktion im Server, URLs für E-Mails und Benachrichtigungen baut genau
  eine Funktion, erlaubte Origins liefert genau eine Funktion. Kein Code setzt Hostnamen oder `/s/<slug>` von Hand
  zusammen. Das Session-Cookie gilt für genau einen Hostnamen, nie für eine Domain (Spezifikation 5.13).
- Objekte im Objektspeicher werden nie überschrieben und nie sofort endgültig gelöscht. Download-URLs stellt nur `api`
  aus, nur für freigegebene Dateien und nur nach Rechteprüfung (Spezifikation 5.10, 7.4).
- Ein Bild, das eine Anfrage mitbringt (Avatar, Icon eines Space), schreibt der Server vor dem Speichern neu
  (`imaging.MakeSquare`); gespeichert und ausgeliefert wird nie, was ankam (Spezifikation 5.10).
- Die Anwendung nutzt von PostgreSQL und Objektspeicher nur, was auch ein verwalteter Dienst bietet: keine
  Erweiterungen und keine Funktionen eines bestimmten S3-Servers ohne Absprache.
- Migrationen bleiben kurz: Solange eine läuft, startet kein Pod. Was Minuten dauern kann, läuft als Job.
- Rolling Updates lassen alte und neue Pods nebeneinander laufen. Schema- und Formatänderungen deshalb nach
  Expand/Contract: Das Release, das eine neue Form zuerst nutzt, darf die alte nicht brechen (kein DROP, kein NOT
  NULL ohne Default, keine Umbenennung); den Contract-Schritt macht erst das Folgerelease. Das gilt auch für
  REST-Verträge, WebSocket-Events, NATS-Subjects und ihre Nachrichten, Job-Argumente und das Session-Cookie: Jedes
  Format bleibt eine Version zurück lesbar.
- Ein PR mit sichtbarer Änderung am Web-Client zeigt in der Beschreibung Screenshots vorher und nachher.

## API-Konventionen

- Jede Ressource hat dedizierte Endpunkte; keine Sammelroute mit dem Ressourcentyp als Parameter.
- Routen sind Nomen. Was etwas anlegt, ist `POST` auf die Sammlung des Neuen (`…/messages`, `…/invitations`,
  `…/commands`), kein Verb.
- Legt ein Aufruf eine lesbare Ressource an, antwortet er mit 201, `Location` auf ihre `GET`-Route und ihrer
  Darstellung.
- Zustand steht unter der Route seines Besitzers; die ID steht im Pfad, nicht im Body. `DELETE` entfernt die
  Ressource, die `GET` unter derselben Route liefert; Teilzustände wie Mitgliedschaft oder Stummschaltung sind eigene
  Unterressourcen.
- Was die Fachlogik nicht kann, bekommt keine Route.
- Fehler verlassen das Backend nur im einheitlichen Format (`code`, `error`, `requestId`, `fields`). Die Codes je
  Operation stehen als `x-error-codes` in der API-Beschreibung. Interne Meldungen von Datenbank, NATS oder Keycloak
  stehen nur im Log unter der `requestId`, nie in einer Antwort.
- Listen blättern über Cursor; es gibt keine unbegrenzten Ergebnismengen.
- Formulare, die einen ganzen Datensatz speichern (Einstellungen von Space, Channel, Profil), schicken den gelesenen
  Stand als `If-Match` mit; der Server lehnt veraltete Stände ab.
- Neue oder umgedeutete Routen und Events ruft der Web-Client erst im Folgerelease auf: Während eines Rollouts
  erreicht er noch Pods des vorigen Release.
