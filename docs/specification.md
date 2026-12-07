# Spezifikation: Nacho

Nacho („Not another chat, obviously“) ist eine mandantenfähige Chat-Plattform.

Status: v0.11, abgestimmt bis auf Abschnitt 10 und die als Vorschlag markierten Punkte; Meilensteine M0 bis M5 umgesetzt; die Produktionsumgebung selbst wartet auf ihren Cluster (9, 10) · Stand: 2026-12-06

Dieses Dokument beschreibt, was gebaut wird (Abschnitte 1 bis 4) und wie (Abschnitte 5 bis 9). Abschnitt 10 sammelt, was noch zu entscheiden ist. Arbeitsregeln für die Umsetzung stehen in [`AGENTS.md`](../AGENTS.md) und [`apps/web/AGENTS.md`](../apps/web/AGENTS.md).

## Änderungen

**v0.11** (Umsetzung von M5). Alles hier ist Vorschlag: entschieden während der Umsetzung, ohne Rückfrage.

- Virenscan mit ClamAV: `worker` reicht jede Datei als Datenstrom an `clamd` weiter, ohne Bibliothek. Was niemand prüfen kann, wird als „nicht geprüft“ freigegeben und bekommt kein Vorschaubild; ohne Scanner gilt das für jede Datei (3.11, 5.10).
- Bei einem Fund bleibt das Objekt liegen, unerreichbar, bis die Datei gelöscht ist, und geht wie jedes andere 30 Tage danach; bisher stand hier, dass es sofort gelöscht wird. Die blockierte Datei zählt deshalb weiter zum Kontingent (3.11, 5.10).
- Einen Fund erfährt die hochladende Person über das Event `file.blocked`; am Eingabefeld geht eine blockierte Datei nicht mehr mit hinaus (3.11, 5.8).
- `file_scan` läuft in einer eigenen Warteschlange (`scans`) mit zehn Versuchen über etwa vier Stunden; `nacho_file_scans_total` zählt die Ergebnisse (5.9). Gibt die Warteschlange einen Scan auf, trägt `file_cleanup` ihn neu ein (Migration `00011`); bisher blieb die Datei dann für immer gesperrt.
- Ein Scan gilt nur für die ganze Datei, und blockierte Dateien lassen sich nicht mehr senden, auch nicht aus einem Tab, der das Event verpasst hat (5.10).
- `clamd` im Chart: eigenes Deployment mit `freshclam` im Pod, bereit nur mit Signaturen, die höchstens zwei Tage alt sind; lokal und in den Tests nur mit der Signatur der Testdatei EICAR. Ein Scanner außerhalb des Charts geht auch (7.1, 7.2).
- Rate Limits im Einzelnen: neun Klassen häufiger Aktionen mit Stoß und Nachschub je Account, eine davon für die Seiten der Mitgliederliste nach der ersten, eine für die Exporte, die Antwort `429 rate_limited` mit `Retry-After` und die Metrik `nacho_rate_limited_total` (5.7). Exakt gezählt werden dazu höchstens 200 angemeldete Dateien je Mitglied und Stunde, darüber `rate_limited` mit der Wartezeit (3.11), und höchstens 1000 Channels je Space (3.5); der Client nennt beide Grenzen. Vor der Anmeldung bremst Traefik je IP-Adresse, ausgenommen was `api` und `worker` selbst bei Keycloak abrufen (5.7, 7.1). Lokal ist der Spielraum der häufigen Aktionen zwanzigmal so groß (7.3).
- Keycloak zeigt nach außen nur noch den Realm der Anwendung; `master` und andere Realms nur mit der Admin-Konsole. Am Token-Endpunkt meldet sich niemand mehr mit Passwort an, auch nicht über `admin-cli` (5.3, 7.1).
- NetworkPolicies für jeden Baustein, ausgehend beschränkt nur für `clamd`, geprüft mit `task test:network`; Pod Security „restricted“ am Namespace, auch für NATS, das dazu Ressourcen und eine Verteilung über die Knoten bekommt (7.1).
- Sicherung im Einzelnen: ein eigener Objektspeicher im Chart auf anderen Knoten als Datenbank und Dateien; PostgreSQL über das Plugin Barman Cloud von CloudNativePG, die Dateien täglich mit rclone, was verschwindet, 30 Tage aufbewahrt; stündlich verschlüsselt nach außerhalb, sobald ein Ziel eingetragen ist; wöchentlich eine geprüfte Wiederherstellung in eine Wegwerf-Kopie. `task test:restore` probt alles lokal und in der CI. Der Cluster braucht dafür cert-manager und das Plugin (6, 7.1, 7.4).
- Account löschen im Einzelnen: Die Person bestätigt mit ihrer E-Mail-Adresse; ist sie irgendwo einziger aktiver Owner, nennt der Dialog diese Spaces, und das Löschen bleibt gesperrt. `api` markiert den Account, beendet alle seine Sessions und trägt `account_delete` ein; ab da meldet er sich nicht mehr an und zählt nirgends mehr als Owner. Der Job löscht die Person bei Keycloak, nimmt sie aus jedem Space und löscht zuletzt die Zeile des Accounts (3.1, 5.3, 5.6, 5.9).
- Die Admin-API von Keycloak spricht nur `worker` an, mit einem eigenen Client (`keycloak.adminClientId`, Client Credentials), der Nutzer sehen und verwalten darf und sonst nichts, im Cluster über den Service von Keycloak. Seit Keycloak 26.8.2 braucht sein Token die Scope `kc-admin-api` (5.3, 7.1).
- Wer einen Space verlässt oder entfernt wird, verliert dort seine Thread-Abos und Benachrichtigungen; bisher blieben sie, bis die Konversation gelöscht war (3.8, 3.14).
- E-Mails an Accounts gehen an die Adresse, die Keycloak gerade für die Person hält, gefragt über die Admin-API; ohne bekannte, bestätigte Adresse geht keine hinaus (5.3).
- Auskunft und Export: Im Profil lädt die Person eine JSON-Datei mit allem, was Nacho zu ihr hält; Owner laden in den Einstellungen eine mit allem im Space, was sie lesen können, auch aus einem gelöschten Space, solange er sich wiederherstellen lässt. Die Datei kommt nach und nach, Seite für Seite in kurzen Transaktionen; Dateien stehen darin als Verweis. Jeder Export eines Space steht im Audit-Protokoll (3.1, 3.3, 3.15, 4.3, 5.7).
- Das Audit-Protokoll bleibt beim Space und geht mit ihm; wer es länger braucht, exportiert den Space vorher (5.6).
- Alarme und Dashboard im Chart (`observability`, alles einzeln abschaltbar): PodMonitor auch für Keycloak und PostgreSQL, Alarmregeln als PrometheusRule mit Fällen, die `promtool` durchspielt (`task chart:rules`, Teil von `task check`), ein Dashboard für Grafana. `worker` meldet dafür auch die aufgegebenen Jobs als `nacho_jobs_discarded` (4.4, 5.9).
- Keycloak schreibt seine Ereignisse nicht mehr ins Log seiner Pods, wo gescheiterte Anmeldungen mit E-Mail- und IP-Adresse standen; es speichert sie weiter 30 Tage und zählt sie als Metrik ohne Person (4.3, 5.3).
- Secrets über External Secrets (`externalSecrets`): je Secret ein ExternalSecret, das alle Felder des Eintrags `<prefix>/<Name des Secrets>` aus OpenBao übernimmt, nur für die Secrets, die die übrigen Schalter brauchen (7.1).
- Der Cluster der Datenbank lässt sich aus der Sicherung neu aufbauen, auf einen Zeitpunkt (`postgres.recovery`); er schreibt danach in einen neuen Ordner der Sicherung (`backup.serverName`). Einmal lokal als Kopie geprobt (7.4).
- Eine Anleitung für den Betrieb (`docs/operations.md`) mit dem Beispiel der Values einer Produktionsumgebung (`docs/values.production.yaml`), das `task chart:check` mitprüft (7.1, 8).
- Lasttests mit `task test:load` und einem eigenen Programm, ohne neue Abhängigkeit; Vorgehen und Ergebnisse in 4.1. Offene Punkte, die auf die Lasttests warteten, nennen, was gemessen ist; was sie nicht messen, wartet auf die erste Umgebung oder auf Bedarf (6, 9).
- Die Auswahl von Personen für eine Direktnachricht und „Hinzufügen“ im Channel suchen auf dem Server und blättern auf Wunsch; der Filter „Geschrieben von“ bekommt ein Suchfeld. `listMembers` filtert dafür nach `status` und `outside`, und die Mitglieder eines Channels tragen ihre Rolle im Space. Kein Teil des Clients liest die Mitgliederliste mehr bis zum Ende (3.12, 3.15, 5.7).
- Der Objektspeicher der Dateien läuft auf Wunsch als Verbund aus vier bis 16 Pods auf verschiedenen Knoten (`objectStore.replicas`), der den Ausfall eines Pods ohne Unterbrechung übersteht. Ein Ausfalltest (`task test:object-store-failover`) beantwortet damit Frage 2 aus 10. Zwei Alarme melden, wenn einem Objektspeicher des Charts Pods fehlen (4.4, 7.1, 10).
- Gelöschte Accounts bleiben nach einem Neuaufbau der Datenbank gelöscht: `account_delete` markiert jede Löschung im Objektspeicher, und `account_deletions_redo` beginnt die neu, die die Datenbank vergessen hat. `backup.retentionDays` ist dafür auf 85 Tage begrenzt (5.3, 5.9, 7.4).
- Lange Texte (über 1000 Zeichen) liest ein Web Worker mit einer Zeitgrenze von 50 ms; was länger braucht, steht als Text da. Skripte unter `assets/` bekommen dafür die CSP `default-src 'none'` (3.7, 5.12).
- Verschwindet die Zeile oder Fehleransicht mit dem Fokus (Zurückziehen, Entfernen, „Erneut versuchen“), geht er an dieselbe Stelle der nächsten Zeile oder an das, was nach dem Laden dasteht, statt an den Anfang des Dokuments (5.12).
- Eine Leiste über dem Inhalt lädt zum Erlauben der Benachrichtigungen ein, solange der Browser nicht gefragt wurde und die Person sie im Profil will; ausblenden lässt sie sich je Browser (3.14). Bisher ging das nur im Profil.
- Listen nach Namen ordnet der Server mit einer eigenen Sortierfolge aus ICU (`name_order`), wie der Web-Client: Umlaute bei ihrem Grundbuchstaben, Ziffern als Zahl. E-Mail-Adressen vergleicht er ohne Rücksicht auf Groß- und Kleinschreibung auch außerhalb von ASCII (5.6).
- Ein `realtime`-Pod hält höchstens `realtime.maxConnections` Verbindungen (5000) und weist den Handshake darüber mit `503` ab; `nacho_realtime_refused_total`, Alarm und Dashboard zeigen es. Das Ziel der Autoskalierung muss darunter liegen. Jede Rolle setzt der Laufzeit von Go eine Speichergrenze aus der ihres Containers (4.4, 5.8, 7.1).
- Traces per OTLP über HTTP (`observability.traces`): eine Spur je Anfrage und je Job, darunter ein Span je Abfrage der Datenbank. Ein Job setzt die Spur der Anfrage fort, die ihn eingetragen hat; was Browser oder Ingress mitschicken, zählt nicht. Spans tragen Route, Status, Name der Abfrage, Art des Jobs und `requestId`, nie Pfade, Parameter, Fehlertexte oder Inhalte; Logs nennen die `traceId` (4.3, 4.4).

**v0.10** (Umsetzung von M4). Alles hier ist Vorschlag: entschieden während der Umsetzung, ohne Rückfrage.

- Dateien im Einzelnen: Höchstzahl je Nachricht, Nachrichten ohne Text, wem eine Datei vor dem Senden gehört, was mit ihr beim Löschen geschieht, welche Bilder ein Vorschaubild bekommen (3.11).
- Upload und Download mit Routen, signierten Adressen, Kontingent, Vorschaubildern und Aufräumen. Die Signatur der Adressen rechnet der Server selbst, ohne SDK (5.10, 6).
- `files` trägt die Zuordnung zur Nachricht selbst; eine Tabelle `message_attachments` gibt es nicht (5.6).
- Der Stand einer Datei geht als `message.updated` an die Konversation; `worker` meldet dafür über NATS (5.8, 5.9). Neue Jobs für Prüfung, Vorschaubild und Aufräumen (5.9).
- Bucket, Hostname `files.` und was ein fremder S3-Dienst mitbringen muss (7.1).
- Suche im Einzelnen: was sie findet, wie eine Anfrage gelesen wird, Reihenfolge, Filter, Hervorhebung, Suchsprache je Space und die Ansicht dazu (3.12). `/search` öffnet sie (3.10), ein Tastenkürzel auch (3.16).
- Der Suchindex steht in einer eigenen Tabelle `message_search` neben den Nachrichten; `spaces` trägt die Suchsprache (5.6, 5.11). Zwei Jobs schreiben ihn nach: nach einem Wechsel der Suchsprache und für Nachrichten, die noch nicht darin stehen (5.9).
- Benachrichtigungen im Einzelnen: die Stufe je Konversation und ihre Voreinstellung, wen eine Nachricht etwas angeht, die drei Wege mit ihren Schaltern, was eine Benachrichtigung zeigt und was der Browser damit tut (3.14). `@here` meint, wer verbunden ist (3.9); `/mute` und `/unmute` (3.10); eine stumme Konversation zählt nicht zum Ungelesenen des Space (3.13).
- Web Push trägt keine Nutzlast und kommt ohne Bibliothek aus; die Adresse eines Browsers gehört zu seiner Session, und der Server ruft nur Push-Dienste, die er kennt (5.9, 6, 7.1). Der Web-Client hat dafür einen Service Worker (5.12).
- Tabellen `notifications` und `push_subscriptions`, die Stufe an der Mitgliedschaft in der Konversation, die Schalter am Account (5.6); die Routen dazu (5.7); das Event `notification.created` (5.8); vier Jobs, und `worker` liest die Presence (5.9).
- E-Mails der Anwendung haben neben dem Text eine gestaltete Fassung (5.9).
- `worker` skaliert im Chart nach CPU und, wo der Cluster die Metrik anbietet, nach dem Rückstand der Jobs; `worker` meldet ihn als `nacho_jobs_waiting` (5.9, 7.1).
- Der Abgleich der E-Mail-Adresse ohne Zutun der Person kommt mit M5 statt mit M4 (5.3).
- Avatar und Icon eines Space als Bild: quadratisch, höchstens 256 Pixel, gespeichert in PostgreSQL statt im Objektspeicher, umgerechnet von `api` und ausgeliefert vom Hostnamen der Anwendung (3.1, 3.2, 4.2, 5.6, 5.7, 5.10). Den Avatar je Space zu überschreiben, kommt erst bei Bedarf (3.1).
- Ein Vorschaubild bekommt nur, wessen Kopf begrenzt, was das Entpacken braucht; WebP deshalb nur verlustbehaftet und ohne komprimierten Alphakanal, kein animiertes (3.11).
- Die Jobs des Suchindex sperren Nachrichten ohne ihre Konversation, als Ausnahme in der Reihenfolge der Sperren (5.5).
- Der Client lädt die Zähler neu, sobald in einer Liste eine Konversation stumm oder wieder laut wird, gleich auf welchem Weg der neue Stand kommt (5.12).
- Stand M4 mit dem, was bewusst fehlt (9).

**v0.9** (Umsetzung von M3). Alles hier ist Vorschlag: entschieden während der Umsetzung, ohne Rückfrage.

- Threads im Einzelnen: Antworten zählen in einer eigenen Folge je Thread, wer wann folgt, der Lesestand je Thread und die Ansicht der gefolgten Threads (3.8).
- Reactions und Mentions im Einzelnen: Höchstzahlen, Reihenfolge, die Schreibweise der Kennungen im Text, wer `@channel` verwenden darf, was als Mention zählt (3.9, 3.13).
- Jede Nachricht trägt eine Fassung, die mit jeder Änderung steigt; die Tabellen für Threads, Reactions und Mentions (5.6).
- Mitglieder lassen sich über einen Teil ihres Namens suchen (3.15).
- Slash-Commands im Einzelnen: Route, Argumente, Antworten in der Sprache des Accounts; `/mute`, `/unmute` und `/search` folgen mit M4 (3.10). Von Hand abwesend gehört zur Mitgliedschaft (3.13).
- Echtzeit: `message.updated` auch für Reactions und neue Antworten, das Event `threads.changed` (5.8).
- Tipp-Anzeige und Presence im Einzelnen: was der Client über die Verbindung meldet und wie viel davon, wer welches Tipp-Signal hört, wie mehrere Pods den Status eines Mitglieds gemeinsam führen, was beim Ausfall eines Pods oder von NATS geschieht (3.13, 5.8). NATS läuft dafür mit JetStream, nur im Arbeitsspeicher (6, 7.1).
- Web-Client: Spaltenbreiten, der Thread in der Adresse, die Tastenkürzel der Vorgabe und wo eigene liegen, der Schnellwechsler (3.16); wie Namen im Eingabefeld zu Kennungen werden, Auswahllisten, Syntaxhervorhebung und die Emoji-Daten als neue Abhängigkeit (5.12).
- Von Hand abwesend stellt man an der Statusanzeige im Kopf der Seitenleiste ein, nicht in einem Menü am eigenen Namen (3.13).
- Stand M3 mit dem, was bewusst fehlt (9).

**v0.8** (Umsetzung von M2). Alles hier ist Vorschlag: entschieden während der Umsetzung, ohne Rückfrage.

- Channels im Einzelnen: Namen, Sichtbarkeit, wer was darf, was Archivieren und Löschen bedeuten, der Haupt-Channel und sein Name, leere private Channels (3.3, 3.5).
- Direktnachrichten haben einen festen Kreis von Teilnehmern und überdauern den Austritt eines von ihnen (3.6).
- Nachrichten: was gespeichert wird, Bearbeiten und Löschen, wiederholtes Senden, Seiten des Verlaufs, Permalink (3.7).
- Lesestand als Sequenznummer; gelöschte Nachrichten zählen weiter mit (3.13).
- Sperren und Sicht über Spaces hinweg für Konversationen (5.5), Tabellen (5.6), neue Fehlercodes und der Aufruf zum Start (5.7), der Job `conversation_purge` (5.9).
- Echtzeit: die Events von M2 und wer sie hört, das Subject `acct.<account>`, Reihenfolge, Verlust und `resync`, Clients im Rückstand, gestaffeltes Trennen (5.8).
- Privat macht einen Channel nur, wer ihm angehört; was daraus folgt, dass auch Owner private Channels nicht sehen, steht als offene Entscheidung in 10 (3.3, 3.5).
- Wer in einem Channel kommt und geht, erfahren nur dessen Mitglieder; Events, die viele Verbindungen zugleich die Datenbank fragen lassen, verteilt `realtime` über Sekunden; die Anbindung an NATS hat Zeitgrenzen und einen begrenzten Puffer (5.8).
- Autoskalierung für `api` und `realtime` im Chart, abschaltbar; `worker` folgt mit M4 (7.1).
- Web-Client: was beim Öffnen einer Konversation zu sehen ist, wann etwas als gelesen gilt, Hilfe beim Tippen von Channel-Namen (3.5, 3.13), der Start in einem Aufruf und das Nachladen nach dem ersten Event (5.12).
- Stand und Aufgeschobenes von M2 (9).

**v0.7** (Umsetzung von M1). Alles hier ist Vorschlag: entschieden während der Umsetzung, ohne Rückfrage.

- Captcha: ALTCHA, selbst gehostet, als Erweiterung im Keycloak-Image; mit Prüfsummen, Prüfung und bekannten Schwächen (5.3, 6).
- Google und Microsoft sind im Chart vorbereitet und abgeschaltet, bis Zugangsdaten eingetragen sind. Der Weg durch Keycloak ist lokal mit einem Stellvertreter-Anbieter geprüft, die Anmeldung mit echten Zugangsdaten noch nicht (5.3, 10).
- Keycloak meldet beendete Sitzungen über den Rückkanal an einen internen Port von `api`; die Session merkt sich den Identity Provider aus dem Claim `idp` (5.3).
- Row-Level Security ist umgesetzt; wie die Datenbank Space, Account und Einladung einer Transaktion kennt, steht in 5.5.
- Wer kein Mitglied ist, bekommt für alles in einem Space dieselbe Antwort wie für einen Space, den es nicht gibt (5.4).
- Regeln der API: Versionen mit `ETag` und `If-Match`, Reihenfolge der Prüfungen, Grenzen als `x-limits` (5.7).
- Spaces, Rollen und Einladungen präzisiert: Grenzen, unveränderlicher Slug, Löschfrist, Verhalten beim Deaktivieren, Entfernen und Wiederkommen (3.2 bis 3.4).
- E-Mails der Anwendung sind reiner Text in der Sprache des Empfängers; Keycloak und `worker` teilen sich eine SMTP-Konfiguration (5.9, 7.1).
- Texte der Keycloak-Seiten und -E-Mails in Deutsch und Englisch; eine Vorlage des Themes ist überschrieben (5.3).
- Was M1 enthält und was bewusst später kommt, steht in 9.
- Aus dem Review von M1: Ohne Namen im Profil legt niemand einen Space an und tritt keinem bei (3.1); die Grenze von 50 Spaces gilt nur für eigenes Anlegen, Beitreten und Wiederherstellen (3.2); Deaktivieren und Reaktivieren eines Owners gehen an alle Owner (3.3); alte Einladungen werden nach 30 Tagen entfernt (3.4); alles, was Mitglieder, Rollen und Einladungen eines Space ändert, läuft hintereinander und prüft Rechte erst danach (5.5); Größe eines Request-Körpers begrenzt (5.7); die Bausteine des Captchas liegen im Repository (5.3); die Liste der eigenen Spaces blättert über einen Cursor (3.2); das Icon eines Space ist genau ein Emoji, Namen zählen in Zeichen, und ein zu langer Name eines Anbieters wird nicht gekürzt, sondern erfragt (5.7); der Stellvertreter-Anbieter ist ein Browser-Test (5.3).

**v0.6** (Umsetzung von M0)

- Registrierung: Keycloak fragt nur die E-Mail-Adresse ab; das Passwort wird nach der Bestätigung gesetzt (5.3).
- Einstellungen des Realms festgelegt: Passwortlänge, Sitzungsdauer, Gültigkeit der Links, Aufbewahrung der Ereignisse (5.3). Vorschlag.
- Abmelden: Die Abmeldung bei Keycloak ist ein Job in der Transaktion, die die Session löscht (5.3).
- Der Login der Anwendung in PostgreSQL heißt immer `nacho_app` (7.4).
- Migrationen sind kurz; lange Umbauten laufen als Job (6).
- Neues Subject `sess.<session>.ended` (5.8).
- Versionen und die Werkzeuge, die bei der Umsetzung dazukamen, stehen in 6.
- Lokal: Hostnamen unter `nacho.localhost` auf Port 8443; `task deploy` statt Tilt (7.2).
- Abschnitt 8 nennt die Ablageorte, wie sie umgesetzt sind.
- Was M0 enthält und was bewusst später kommt, steht in 9.

**v0.5**

- Bestätigt: Go, Vite statt Next.js, Login über das Go-Backend, Virenscan in M5, keine eigene Registry, Captcha aus der EU als fremde Keycloak-Erweiterung.
- Offen bleibt nur, was in Abschnitt 10 steht.

**v0.4**

- NATS statt Valkey für die Verteilung von Events und für Presence (5.8); Rate Limits ohne eigenen Speicher (5.7).
- Review-Skill `nacho-review`, übertragen aus `sl-review` von Storelogix (8).

**v0.3**

- Keycloak hält die Nutzer selbst; das SPI auf die Anwendungsdatenbank entfällt (5.3).
- Alles läuft im Cluster, auch PostgreSQL und Objektspeicher; Sicherung und Wiederherstellung beschrieben (7.4).
- Der Observability-Stack ist vorhanden und nicht Teil des Projekts (4.4).
- URLs bleiben pfadbasiert, Subdomains und eigene Domains sind vorbereitet (5.13).
- Virenscan technisch beschrieben (5.10).
- Eigenes Design-System statt `@storelogix-v2` (5.12).
- Bestätigt: Markdown-Eingabefeld, eingebaute Slash-Commands, Spaces für jeden, Google und Microsoft als Login, Verbleib von Nachrichten gelöschter Accounts, Zielwerte.
- Produktname Nacho.

**v0.2**

- Slash-Commands, mehrere Owner, mehrere Standard-Channels, Tipp-Anzeige.
- Web-Client und Infrastruktur am Referenzprojekt `storelogix-v2-poc` ausgerichtet.

## Entscheidungsstand

„Bestätigt“ heißt: von dir so vorgegeben oder ausgewählt. „Vorschlag“ heißt: meine Empfehlung, die du noch kippen kannst.

| # | Thema | Entscheidung | Status |
|---|---|---|---|
| 1 | Produktart | Kommerzielles SaaS für viele fremde Mandanten | bestätigt |
| 2 | Clients | Zunächst nur Web | bestätigt |
| 3 | Identity Provider | Keycloak mit eigenem Nutzerspeicher, ohne SPI | bestätigt |
| 4 | Login-Modell | Ein Realm, ein Account je E-Mail-Adresse, ein Login für alle Spaces; E-Mail und Passwort, Google, Microsoft | bestätigt |
| 5 | Mandanten-SSO | Nicht in v1, aber vorbereitet | bestätigt |
| 6 | Umfang v1 | Kern plus Threads/Reactions/Mentions, Dateien, Suche, Presence/Benachrichtigungen, eingebaute Slash-Commands | bestätigt |
| 7 | Spaces anlegen | Jeder Account mit bestätigter E-Mail-Adresse | bestätigt |
| 8 | Gelöschte Accounts | Nachrichten bleiben im Space, Verfasser wird „Gelöschter Nutzer“ | bestätigt |
| 9 | Zielwerte | Wie in 4.1 | bestätigt |
| 10 | URL-Schema | Pfadbasiert; Subdomains und eigene Domains vorbereitet | bestätigt |
| 11 | Betrieb | Kubernetes, lokal kind, dieselben Helm-Charts; alle Datenspeicher zunächst im Cluster | bestätigt |
| 12 | Observability | Vorhandener Stack wird genutzt, nicht mitgebaut | bestätigt |
| 13 | Design-System | Eigenes, nach der Mechanik von Storelogix; keine eigene Registry, solange es nur ein Frontend gibt | bestätigt |
| 14 | Eingabefeld | Markdown-Textfeld | bestätigt |
| 15 | Backend-Sprache | Go (Begründung in 6.1) | bestätigt |
| 16 | Web-Client | React 19, TypeScript, Vite, TanStack Router/Query/Virtual/Hotkeys; kein Next.js (5.12) | bestätigt |
| 17 | Datenhaltung | PostgreSQL, gemeinsames Schema, `space_id` plus Row-Level Security | Vorschlag; in M1 so umgesetzt (5.5) |
| 18 | Echtzeit | WebSocket-Dienst, Fan-out über NATS | bestätigt |
| 19 | Web-Anmeldung | Go-Backend führt den Login, Browser bekommt nur ein Session-Cookie | bestätigt |
| 20 | Zuschnitt | Modularer Monolith mit drei getrennt skalierbaren Rollen | Vorschlag; in M0 so umgesetzt |
| 21 | Virenscan | ClamAV, eingebaut in M5 vor dem ersten zahlenden Kunden (5.10) | bestätigt |
| 22 | Captcha | Alternative aus der EU als fremde Erweiterung im Keycloak-Image | bestätigt |
| 23 | Captcha-Produkt | ALTCHA, selbst gehostet, ohne Aufruf bei Dritten (5.3) | Vorschlag; in M1 so umgesetzt |
| 24 | E-Mail-Angabe externer Anbieter | Google wird vertraut, Microsoft nicht (5.3) | Vorschlag; lokal mit einem Stellvertreter geprüft, mit echten Zugangsdaten nicht (5.3, 10) |
| 25 | Grenzen je Account und Space | 50 Mitgliedschaften und 5 neue Spaces am Tag je Account, 200 Einladungen am Tag je Space (3.2, 3.4) | Vorschlag; in M1 so umgesetzt |

## 1. Ziel und Abgrenzung

Eine Team-Chat-Plattform nach dem Vorbild von Slack. Jeder Mandant bekommt einen eigenen Space mit eigenen Mitgliedern, Channels und Inhalten. Eine Person meldet sich einmal an und wechselt über einen Space-Switcher zwischen allen Spaces, in denen sie Mitglied ist.

### 1.1 In v1 enthalten

- Registrierung, Login, Account-Verwaltung
- Spaces anlegen, Space-Switcher, Einladungen, Rollen
- Öffentliche und private Channels, Direktnachrichten (1:1 und Gruppen)
- Nachrichten in Echtzeit, Bearbeiten, Löschen
- Threads, Reactions, Mentions
- Slash-Commands (eingebaute)
- Datei-Uploads mit Vorschaubildern
- Volltextsuche
- Presence, Tipp-Anzeige, Lesestand mit Ungelesen-Zählern
- Benachrichtigungen im Browser, per Web Push und per E-Mail

### 1.2 Nicht in v1

- Audio- und Video-Calls, Screensharing
- Bots, Webhooks, öffentliche API, eigene Slash-Commands der Mandanten (Erweiterungspunkt in 3.10)
- Geteilte Channels zwischen Spaces
- Native Desktop- und Mobil-Clients (Web-Client und API werden so gebaut, dass sie später andocken können)
- Mandanteneigener Identity Provider (vorbereitet, siehe 5.3)
- Subdomain oder eigene Domain je Space (vorbereitet, siehe 5.13)
- Abrechnung (Plan-Feld und Limits je Space werden vorbereitet)
- Ende-zu-Ende-Verschlüsselung (steht im Konflikt mit serverseitiger Suche und Benachrichtigungen)
- Gastzugänge, Link-Vorschauen, Custom Emoji, Nutzergruppen, geplante Nachrichten, angepinnte Nachrichten

## 2. Begriffe

| Begriff | Bedeutung |
|---|---|
| Account | Globale Identität einer Person, eindeutig über die E-Mail-Adresse. |
| Space | Ein Mandant. Abgeschlossener Bereich mit eigenen Mitgliedern, Channels, Nachrichten und Dateien. |
| Mitgliedschaft | Verbindung zwischen einem Account und einem Space, mit Rolle und Space-spezifischem Profil. Innerhalb eines Space tritt eine Person immer als Mitglied auf, nie als Account. |
| Konversation | Oberbegriff für alles, worin Nachrichten stehen: öffentlicher Channel, privater Channel, Direktnachricht, Gruppen-Direktnachricht. |
| Thread | Antworten auf eine Nachricht, eine Ebene tief. |
| Plattform-Admin | Betreiberrolle über allen Spaces. Kein Mitglied eines Space. |

## 3. Funktionale Anforderungen

### 3.1 Account und Anmeldung

- Registrierung mit E-Mail und Passwort oder über Google oder Microsoft. Die E-Mail-Adresse muss bestätigt sein, bevor ein Space angelegt oder eine Einladung angenommen werden kann.
- Die Registrierung ist gegen Missbrauch gesichert: Captcha, Rate Limit je IP-Adresse, Schutz gegen Passwort-Raten.
- Passwort zurücksetzen, E-Mail-Adresse ändern und Zwei-Faktor-Anmeldung (TOTP, Passkeys) laufen über Keycloak.
- Ein Login gilt für alle Spaces. Abmelden beendet die Sitzung in allen Spaces und allen Tabs.
- Der Account hat ein globales Profil (Name, Avatar, Sprache). Den Namen erfragt die Anwendung beim ersten Login; liefert der Anbieter der Anmeldung einen mit, übernimmt sie ihn einmal, und danach gehört er der Person. Ohne Namen legt niemand einen Space an und tritt keinem bei: Im Space tritt jede Person unter ihrem Namen auf. Je Space lassen sich Anzeigename und Avatar überschreiben (Stand M4: noch nicht umgesetzt, 9).
- Der Avatar ist ein Bild oder, ohne eines, die Initialen des Namens (Vorschlag, M4). Der Browser schneidet das gewählte Bild mittig quadratisch zu und verkleinert es; es gilt sofort, ohne „Speichern“, und lässt sich nach einer Rückfrage wieder entfernen. Andere sehen ein neues Bild, wenn sie das nächste Mal laden: Wie ein neuer Name geht es nicht als Event hinaus (5.8). Die Sprache steht auf „automatisch“, bis die Person eine wählt: Dann gilt die des Browsers, sonst Englisch.
- Mitglieder eines Space sehen nicht, in welchen anderen Spaces eine Person Mitglied ist.
- Auskunft: Im Profil lädt die Person eine JSON-Datei mit allem, was Nacho zu ihr speichert: Profil und Bild, die Sessions, die noch gelten, und die Browser mit Web Push, ohne Tokens und ohne die Adresse beim Push-Dienst, und je Space, in dem sie aktives Mitglied ist, die Mitgliedschaft, die Konversationen, denen sie angehört, was sie geschrieben hat, auch in Konversationen, die sie verlassen hat, mit den Reactions daran und den Angaben zu den Dateien, und ihre eigenen Reactions. Was andere schrieben, steht nicht darin, ebenso wenig Spaces, die sie verlassen hat oder in denen sie deaktiviert ist: Was dort steht, gehört dem Space und kommt nur über dessen Export (3.15). Ein gelöschter Space steht mit dem Zeitpunkt seiner Löschung darin, bis er endgültig entfernt ist: So lange hält Nacho, was sie dort geschrieben hat. Dafür und für nichts sonst kommt auch ein Mitglied ohne die Rolle Owner noch in ihn hinein, nur lesend (Vorschlag, M5). Passwort, zweite Faktoren und Anmeldungen über Google oder Microsoft zeigt Keycloak auf seiner Kontoseite (Vorschlag, M5).
- Account löschen: entfernt alle Mitgliedschaften, das Profil und den Login. Nachrichten bleiben im Space; als Verfasser steht „Gelöschter Nutzer“. Ist die Person letzter Owner eines Space, muss sie vorher einen weiteren Owner ernennen oder den Space löschen.
- Gelöscht wird im Profil, nach Eingabe der eigenen E-Mail-Adresse (Groß- und Kleinschreibung zählen nicht). Ist die Person in einem Space der einzige aktive Owner, nennt der Dialog diese Spaces mit einem Link zu ihren Mitgliedern, statt nach der Adresse zu fragen; ein deaktivierter Owner zählt dabei nicht. Mit dem Löschen ist die Person auf allen Geräten abgemeldet, und eine Seite sagt, was noch geschieht. Was übrig ist, erledigt ein Job binnen Minuten (5.3). Rückgängig machen lässt es sich nicht; mit derselben Adresse kann sich die Person danach neu registrieren, als neuer Account ohne Spaces (Vorschlag, M5).
- Eine gelöschte Person verlässt jeden Space, wie wenn sie selbst ginge: Sie tritt aus allen Channels aus, die übrigen Owner hören davon wie beim Austritt eines Owners, und das Audit-Protokoll hält es mit dem Grund fest. Was sie geschrieben und hochgeladen hat, bleibt; Einladungen, die sie verschickt hat, nennen ihren Namen nicht mehr. Avatar und Einstellungen gehen mit dem Account (Vorschlag, M5).

### 3.2 Spaces und Space-Switcher

- Jeder Account mit bestätigter E-Mail-Adresse kann Spaces anlegen und wird deren erster Owner. Ein Account legt höchstens 5 Spaces am Tag an (gezählt über die letzten 24 Stunden) und ist in höchstens 50 Spaces zugleich Mitglied (Vorschlag). Beide Grenzen gelten für das, was ein Account selbst tut: anlegen, beitreten und einen gelöschten Space wiederherstellen. Gelöschte Spaces zählen bei den 50 nicht mit; wer einen zurückholt, braucht deshalb wie beim Anlegen einen freien Platz. Wen ein Owner oder Admin reaktiviert, der kommt auch über die Grenze zurück: Eine Ablehnung würde dem Space verraten, in wie vielen anderen die Person ist. Die Grenze ist damit eine gegen Missbrauch, keine feste Zusage. Die Liste der eigenen Spaces hängt deshalb nicht an ihr: Sie blättert wie jede andere Liste über einen Cursor (erst die lebenden Spaces, dann die gelöschten, jeweils nach Namen), und der Web-Client holt alle Seiten, weil Leiste und Navigation die ganze Liste brauchen.
- Ein Space hat Name, Icon und einen eindeutigen Slug für die URL. Das Icon ist ein Emoji oder ein Bild, das Bild hat Vorrang; ohne beides stehen die Initialen des Namens (Vorschlag, M4). Ein Bild als Icon sehen alle Mitglieder sofort; entfernt wird es erst nach einer Rückfrage. Der Slug ist ein gültiger DNS-Name (Kleinbuchstaben, Ziffern, Bindestrich, höchstens 63 Zeichen) und keiner der reservierten Namen (`app`, `auth`, `api`, `www`, `admin`, `files`, `mail`, `status` und ähnliche), damit er später als Subdomain dienen kann. Er wird beim Anlegen gewählt und bleibt danach unverändert (Vorschlag): Links bleiben gültig, und niemand übernimmt die Adresse eines umbenannten Space. Umbenennen mit Weiterleitung kommt, wenn es jemand braucht.
- Der Space-Switcher zeigt alle Spaces des Accounts mit Icon und einem Zähler für Ungelesenes und Mentions. Die Zähler aktualisieren sich live, auch für Spaces, die gerade nicht geöffnet sind.
- Wechseln geschieht ohne erneute Anmeldung und ohne Neuladen der Seite. Der zuletzt geöffnete Space und die zuletzt geöffnete Konversation je Space werden gemerkt.
- Aus dem Switcher heraus: neuen Space anlegen, offene Einladungen annehmen.
- Space löschen: nur Owner, mit Bestätigung durch Eingabe des Slugs. Für alle anderen ist der Space sofort weg, offene Einladungen gelten nicht mehr; nur die Auskunft über den eigenen Account nennt ihn noch (3.1). Owner sehen ihn weiter als gelöscht und können ihn 30 Tage lang wiederherstellen; danach entfernt ihn ein Job endgültig, einschließlich Dateien. Der Slug bleibt bis dahin vergeben.

### 3.3 Rollen und Rechte

| Aktion | Owner | Admin | Member |
|---|---|---|---|
| Space löschen | ja | nein | nein |
| Space exportieren | ja | nein | nein |
| Owner ernennen und herabstufen | ja | nein | nein |
| Space-Einstellungen ändern | ja | ja | nein |
| Rollen Admin und Member vergeben, Mitglieder deaktivieren oder entfernen | ja | ja, außer bei Ownern | nein |
| Mitglieder einladen | ja | ja | einstellbar je Space |
| Channels anlegen | ja | ja | einstellbar je Space |
| Standard-Channels festlegen | ja | ja | nein |
| Öffentlichen Channels beitreten, Nachrichten schreiben | ja | ja | ja |
| Channels archivieren oder löschen | ja | ja | nein |
| Channel umbenennen | ja | ja | wer ihn angelegt hat |
| Channel privat machen | als Mitglied des Channels | als Mitglied des Channels | wer ihn angelegt hat und ihm angehört |
| Thema und Beschreibung eines Channels setzen | ja | ja | als Mitglied des Channels |
| Andere einem Channel hinzufügen | als Mitglied; in öffentliche Channels immer | wie Owner | als Mitglied des Channels |
| Andere aus einem Channel entfernen | ja | ja | nein |
| Eigene Nachrichten bearbeiten und löschen | ja | ja | ja |
| Fremde Nachrichten löschen | ja | ja | nein |
| `@channel` und `@here` verwenden | ja | ja | einstellbar je Space |

Rechte an Channels und Nachrichten gelten in den Konversationen, die jemand sieht (Vorschlag): Ein privater Channel und eine Direktnachricht sind auch für Owner und Admins nicht vorhanden, solange sie nicht dazugehören, und fremde Nachrichten löscht nur, wer die Konversation lesen kann. Fremde Nachrichten bearbeitet niemand.

**Mehrere Owner.** Ein Space hat einen oder mehrere gleichberechtigte Owner, damit bei Krankheit oder Ausfall jemand handlungsfähig bleibt.

- Jeder Owner kann weitere Owner ernennen und Owner herabstufen, auch andere.
- Ein Space hat immer mindestens einen Owner: Der letzte kann weder herabgestuft noch entfernt werden und kann den Space nicht verlassen.
- Schutz vor Missbrauch unter gleichberechtigten Ownern: Ernennung, Herabstufung, Deaktivierung und Reaktivierung eines Owners sowie Löschung und Wiederherstellung des Space gehen als E-Mail an alle aktiven Owner und ins Audit-Protokoll, außerdem an die Person, die es trifft; die Löschung lässt sich 30 Tage lang von jedem Owner rückgängig machen. Was die E-Mail auslöst, richtet sich nach der Rolle, nicht danach, ob sie gerade gilt: Auch wer einem deaktivierten Owner die Rolle nimmt oder ihn entfernt, löst sie aus. Wer sie bekommt, richtet sich nach dem Zugang: Ein deaktivierter Owner erfährt nur, was ihn selbst betrifft, solange er ausgesperrt ist (Vorschlag).

**Deaktivieren, entfernen, verlassen** (Vorschlag, in M1 so umgesetzt).

- Deaktivieren sperrt jemanden, ohne die Mitgliedschaft zu beenden: Der Space ist für die Person weg, sie bleibt mit Rolle in der Mitgliederliste und lässt sich wieder aktivieren. Eine Einladung bringt sie nicht zurück. Niemand deaktiviert sich selbst. Ein deaktivierter Owner behält die Rolle, zählt aber nicht als Owner: Der letzte aktive Owner lässt sich nicht deaktivieren.
- Entfernen und Verlassen beenden die Mitgliedschaft. Der Eintrag bleibt stehen, damit Geschriebenes seinen Verfasser behält; die Rolle verfällt. Wer über eine neue Einladung zurückkommt, ist wieder dasselbe Mitglied, mit der Rolle Member.
- Jedes Mitglied kann den Space verlassen und seinen Anzeigenamen im Space ändern; den Anzeigenamen ändert niemand für andere.
- E-Mail-Adressen der Mitglieder sehen nur Owner und Admins; jedes Mitglied sieht die eigene.

Die Rolle „Gast“ (Zugriff nur auf ausdrücklich freigegebene Channels) ist im Datenmodell vorgesehen, aber nicht Teil von v1.

### 3.4 Einladungen

- Einladung per E-Mail: einmal gültiger Link, 7 Tage gültig, an die eingeladene Adresse gebunden. Angenommen werden kann sie nur von dem Account mit genau dieser bestätigten Adresse.
- Einladungslink: mehrfach nutzbar, mit Ablaufdatum und optionaler Obergrenze, jederzeit widerrufbar. Je Space abschaltbar.
- Wer noch keinen Account hat, wird zur Registrierung bei Keycloak geleitet (E-Mail-Adresse vorbelegt) und landet danach wieder bei der Einladung.
- Admins sehen offene Einladungen und können sie zurückziehen oder erneut senden.

Im Einzelnen (Vorschlag, in M1 so umgesetzt):

- Je Adresse und Space gibt es höchstens eine offene Einladung. Wer dieselbe Adresse noch einmal einlädt oder die Einladung erneut sendet, erneuert sie: neuer Link, neue Frist, der alte Link gilt nicht mehr.
- Ein Einladungslink gilt 7 Tage, wenn nichts anderes gewählt wird, höchstens 30; die Obergrenze liegt zwischen 1 und 1000 Nutzungen. Die Adresse des Links zeigt die Anwendung genau einmal, beim Anlegen; gespeichert ist nur ein Hash.
- Wer angemeldet ist, bekommt offene Einladungen an die eigene Adresse im Space-Switcher angeboten, ohne den Link aus der E-Mail zu brauchen.
- Wer einem Link folgt und schon Mitglied ist, landet im Space; die Einladung wird dabei nicht verbraucht.
- Eine Einladung an die Adresse eines Mitglieds geht hinaus wie jede andere. So erfährt über das Einladen niemand, wessen Adresse schon Mitglied ist.
- Ein Space verschickt höchstens 200 Einladungen am Tag (gezählt über die letzten 24 Stunden), E-Mails und Links zusammen. Das begrenzt, wie viele fremde Adressen sich über Nacho anschreiben lassen.
- Wer einladen darf, sieht auch die offenen Einladungen und kann sie zurückziehen. Dürfen Member einladen, gilt das auch für sie.
- Der Link zeigt vor der Annahme nur Name und Icon des Space, und nur angemeldeten Personen. Eine E-Mail-Einladung zeigt auch das nur dem Account mit der eingeladenen Adresse.
- Schaltet ein Space Einladungslinks ab, gelten seine Links nicht mehr, bleiben aber in der Liste und lassen sich zurückziehen. Schaltet er sie wieder ein, gelten sie wieder, soweit sie nicht abgelaufen sind.
- Meldet der Mailserver, dass es die eingeladene Adresse nicht gibt, wird die E-Mail nicht noch einmal versucht (5.9). Die Einladung bleibt in der Liste und lässt sich erneut senden oder zurückziehen.
- Eine Einladung, die abgelaufen oder zurückgezogen ist, wird 30 Tage später gelöscht, und mit ihr die eingeladene Adresse.

### 3.5 Channels

- Öffentliche Channels sind für alle Mitglieder des Space auffindbar und beitretbar. Private Channels sind nur für ihre Mitglieder sichtbar; Beitritt nur durch Hinzufügen.
- Channel-Namen sind je Space eindeutig (Kleinbuchstaben, Ziffern, Bindestrich).
- Anlegen, umbenennen, Thema und Beschreibung setzen, archivieren (bleibt lesbar und durchsuchbar, nimmt keine Nachrichten mehr an), löschen.
- Channel-Übersicht zum Stöbern, Beitreten und Verlassen.
- Ein privater Channel lässt sich nicht in einen öffentlichen umwandeln, umgekehrt schon.

**Standard-Channels.** Owner und Admins können beliebig viele öffentliche Channels als Standard-Channel markieren.

- Neue Mitglieder treten allen Standard-Channels automatisch bei.
- Wird ein Channel nachträglich zum Standard-Channel, lässt sich wählen, ob auch die bestehenden Mitglieder hinzugefügt werden.
- Genau einer der Standard-Channels ist der Haupt-Channel. Ihm gehören immer alle Mitglieder an, niemand kann ihn verlassen. Er wird beim Anlegen des Space erzeugt; Owner und Admins können einen anderen Standard-Channel zum Haupt-Channel machen.
- Die übrigen Standard-Channels lassen sich verlassen.
- Solange ein Channel Standard-Channel ist, kann er weder archiviert noch gelöscht noch privat gemacht werden.

Im Einzelnen (Vorschlag, in M2 so umgesetzt):

- Ein Name hat 1 bis 80 Zeichen: Kleinbuchstaben und Ziffern jeder Schrift, Schriftzeichen ohne Groß- und Kleinschreibung und der Bindestrich, mindestens ein Zeichen davon kein Bindestrich. Der Server schreibt nichts um: Einen Namen mit Großbuchstaben lehnt er ab, statt ihn umzuwandeln, damit gespeichert ist, was gesendet wurde; das Umwandeln beim Tippen ist Sache des Clients. Eindeutig ist der Name unter allen Channels des Space, auch den privaten und archivierten. Dass ein Name vergeben ist, erfährt damit auch, wer den privaten Channel dieses Namens nicht sieht; das ist der Preis eindeutiger Namen.
- Das Thema ist eine Zeile von höchstens 250 Zeichen, die Beschreibung ein Text von höchstens 1000 Zeichen.
- Der Haupt-Channel heißt `allgemein`, wenn der Space auf Deutsch angelegt wird, sonst `general`. Er lässt sich umbenennen wie jeder andere.
- Einen öffentlichen Channel sieht jedes Mitglied des Space mit Name, Thema, Beschreibung und Mitgliedern. Den Verlauf liest und den Lesestand führt nur, wer beigetreten ist; der Beitritt ist ein Klick. Einen privaten Channel gibt es für alle anderen nicht: Die API antwortet wie für einen Channel, den es nicht gibt.
- Wer einem Channel beitritt oder hinzugefügt wird, beginnt ohne Ungelesenes. Was vorher geschrieben wurde, kann die Person lesen; es zählt nur nicht als neu.
- Hinzufügen lässt sich nur, wer im Space aktiv ist. Wer den Space verlässt oder entfernt wird, verlässt alle Channels; wer wiederkommt, tritt den Standard-Channels neu bei. Deaktivieren ändert an den Channels nichts.
- Ein archivierter Channel ist eingefroren: keine neuen Nachrichten, kein Bearbeiten und Löschen von Nachrichten, kein Beitritt, keine Änderung an Name, Thema oder Art. Er lässt sich lesen, verlassen, löschen und zurückholen; das Zurückholen kann in derselben Anfrage weitere Änderungen mitbringen.
- Löschen ist endgültig und hat keine Frist: Der Channel ist für alle sofort weg und sein Name frei, ein Job entfernt ihn mit allem, was darin geschrieben wurde (5.9). Der Client fragt vorher nach.
- Verlässt das letzte Mitglied einen privaten Channel, wird er gelöscht: Niemand könnte ihn je wieder betreten. Ein öffentlicher Channel ohne Mitglieder bleibt und lässt sich wieder betreten.
- Privat macht einen Channel nur, wer ihm angehört, auch als Owner oder Admin. Wer nicht dazugehört, verlöre ihn mit der Änderung selbst aus dem Blick, und einen Channel ohne Mitglieder sähe danach niemand mehr. Ein privater Channel hat so immer mindestens ein Mitglied. Wer ihn privat machen will, tritt vorher bei.
- Weil auch Owner und Admins einen privaten Channel nicht sehen, dem sie nicht angehören, kann ihn in zwei Fällen niemand verwalten. Ist sein einziges Mitglied deaktiviert, bleibt er bestehen und sein Name belegt, bis die Person wieder aktiv ist oder den Space verlässt. Und wer das letzte Mitglied eines privaten Channels aus dem Space entfernt, löscht damit den Channel und alles darin, ohne von ihm zu wissen; das Audit-Protokoll hält die Löschung fest. Ob Owner private Channels verwalten können sollen, ohne sie zu lesen, ist offen (10).
- Wird ein anderer Standard-Channel zum Haupt-Channel, gehören ihm von da an alle Mitglieder des Space an; der bisherige bleibt ein Standard-Channel. Ein privater oder archivierter Channel wird weder Standard- noch Haupt-Channel.
- Ein Space hat höchstens 1000 Channels, archivierte mitgezählt, gelöschte nicht (Vorschlag, M5). Darüber lehnt der Server das Anlegen mit `limit_reached` ab.
- Im Web-Client hilft das Namensfeld beim Tippen: Es schreibt klein und macht aus Leerraum einen Bindestrich. Mehr ändert es nicht; ein Zeichen, das nicht erlaubt ist, bleibt stehen und wird als Fehler gezeigt. Was jemand an einem Channel nicht darf, ist dort nicht bedienbar und sagt, woran es liegt (Recht, kein Mitglied, archiviert, privat, Standard- oder Haupt-Channel). Vor „privat machen“, „Haupt-Channel“, Verlassen, Entfernen und Löschen fragt er nach; Archivieren lässt sich zurücknehmen und fragt nicht.

### 3.6 Direktnachrichten

- 1:1 und Gruppen bis 8 Personen, immer innerhalb eines Space. Dieselben zwei Personen haben in zwei Spaces zwei getrennte Unterhaltungen.
- Zwischen denselben Teilnehmern gibt es je Space genau eine Unterhaltung.

Im Einzelnen (Vorschlag, in M2 so umgesetzt):

- Der Kreis der Teilnehmer steht fest: Niemand kommt dazu, niemand geht. Mit einer Person mehr oder weniger ist es eine andere Unterhaltung. Eine Direktnachricht hat weder Namen noch Thema und lässt sich nicht archivieren oder löschen.
- Eröffnen lässt sie sich nur mit aktiven Mitgliedern des Space, und nicht mit sich allein. Wer sie ein zweites Mal eröffnet, bekommt die bestehende, auch wenn inzwischen jemand daraus deaktiviert ist.
- Verlässt jemand den Space oder wird entfernt, bleibt die Unterhaltung für die anderen, wie sie ist; die Person steht weiter als Teilnehmer darin, als entfernt gekennzeichnet. Kommt sie zurück, hat sie die Unterhaltung wieder.

### 3.7 Nachrichten

- Senden, eigene Nachrichten bearbeiten (mit „bearbeitet“-Markierung) und löschen.
- Eingabe als Markdown in einem Textfeld. Erlaubte Teilmenge: fett, kursiv, durchgestrichen, Inline-Code, Codeblock mit Syntaxhervorhebung, Zitat, Listen, Links. Kein HTML.
- Was sich nicht darstellen lässt, steht als Text da (Vorschlag): Reicht der Baum, den der Parser aus einer Nachricht liest, tiefer als 100 Ebenen (ineinander gesteckte Zitate, Listen, Betonungen; eine Liste in einer Liste sind vier), oder scheitert der Parser an ihr, zeigt der Client sie, wie sie getippt wurde: mit ihren Zeilen und Mentions, ohne Formatierung. Der Client liest jede Nachricht dafür selbst, bevor er sie darstellt. Anlass: Eine Nachricht aus Tausenden Listenzeichen in einer Zeile oder Tausenden Sternen um ein Wort brachte die Darstellung an die Grenze ihres Aufrufstapels und nahm jedem, der die Konversation öffnete, den Verlauf. Der Server speichert auch so einen Text, wie er ist. Für einen langen Text gilt außerdem eine Zeitgrenze (Vorschlag, M5): Bis 1000 Zeichen liest ihn die Seite sofort selbst, was auch für einen mit Absicht gebauten nur Millisekunden kostet. Einen längeren liest ein Worker, und braucht er dafür mehr als 50 ms, steht der Text als Text da. Ein gewöhnlicher Text der größten erlaubten Länge braucht gut ein Viertel davon, einer aus Tausenden Sternen und Unterstrichen lokal gemessen knapp eine halbe Sekunde, die er sonst bei jedem Öffnen der Konversation kostete. Bis der Worker antwortet, steht der Text als Text da.
- Unicode-Emoji mit Auswahl-Dialog.
- Maximale Länge 10.000 Zeichen.
- Verlauf wird rückwärts nachgeladen; jede Nachricht hat einen Permalink.
- Ein Entwurf je Konversation bleibt im Browser erhalten.
- Doppeltes Senden bei Netzwerkfehlern wird über eine vom Client vergebene ID verhindert.

Im Einzelnen (Vorschlag, in M2 so umgesetzt):

- Der Server speichert den Text, wie er ist, und deutet ihn nicht: Markdown stellt der Client dar, HTML darin bleibt Text. Vereinheitlicht werden nur die Zeilenenden; Leerraum am Ende und Leerzeilen am Anfang entfallen, die Einrückung der ersten Zeile bleibt, weil Markdown sie liest. Die Länge zählt in Zeichen (Codepoints), nach diesem Schritt.
- Steuerzeichen außer Zeilenumbruch und Tabulator lehnt der Server ab. Unsichtbare Zeichen bleiben anders als in Namen erlaubt: Schriften von rechts nach links und Emoji brauchen sie, und eine Nachricht steht in einem eigenen Block, über den sie nicht hinauswirkt.
- Bearbeiten kann nur, wer die Nachricht geschrieben hat, ohne Frist. Frühere Fassungen werden nicht aufbewahrt. Unverändert gespeichert ist eine Nachricht nicht bearbeitet.
- Eine gelöschte Nachricht verliert ihren Text sofort, auch in der Datenbank. Ihr Platz im Verlauf bleibt als „Nachricht gelöscht“ stehen, damit die Reihenfolge keine Lücke bekommt. Löscht jemand eine fremde Nachricht, steht das im Audit-Protokoll, ohne den Text.
- Die ID des Clients gilt je Verfasser und Konversation. Dieselbe Nachricht ein zweites Mal gesendet liefert die gespeicherte zurück, was auch immer inzwischen mit ihr geschah.
- Der Verlauf wird in Seiten nach der Sequenznummer gelesen, rückwärts von einer Nachricht aus oder vorwärts; gelöschte Nachrichten stehen als Platzhalter darin.
- Der Permalink ist `/s/<slug>/c/<konversation>/m/<nachricht>` und öffnet die Konversation an dieser Stelle. Wer sie nicht lesen darf, bekommt dasselbe zu sehen wie für eine Adresse, die es nicht gibt.
- Wer etwas sendet, hat die Konversation bis dahin gelesen.
- Wer zu oft in kurzer Zeit sendet, bearbeitet oder löscht, wird gebremst (5.7, M5).

### 3.8 Threads

- Antworten auf eine Nachricht bilden einen Thread, eine Ebene tief. Der Thread öffnet sich in einer Seitenleiste.
- Die Ausgangsnachricht zeigt Anzahl der Antworten, Zeitpunkt der letzten Antwort und die Beteiligten.
- Wer in einem Thread schreibt oder darin erwähnt wird, folgt ihm automatisch und wird über neue Antworten benachrichtigt. Folgen lässt sich je Thread ab- und anschalten.
- Antworten in Threads zählen nicht zum Ungelesen-Zähler des Channels.

Im Einzelnen (Vorschlag, in M3 so umgesetzt):

- Eine Antwort ist eine Nachricht derselben Konversation, die auf ihre Ausgangsnachricht zeigt. Sie steht im Verlauf des Threads, nicht in dem der Konversation, und zählt in einer eigenen lückenlosen Folge je Thread, beginnend bei 1. Die Sequenz der Konversation kennt Antworten nicht: Ihr Zähler für Ungelesenes bleibt die Differenz zweier Zahlen (3.13).
- Geantwortet wird auf eine Nachricht des Verlaufs, nicht auf eine Antwort. Eine gelöschte Nachricht beginnt keinen Thread; hat sie schon Antworten, bleibt er offen. Gelöschte Antworten bleiben als Platzhalter stehen und zählen weiter. In einem archivierten Channel antwortet niemand.
- Die Ausgangsnachricht führt die Zahl der Antworten, Zeitpunkt und Sequenznummer der letzten und die bis zu fünf Mitglieder, die zuletzt geantwortet haben. Der Client zeigt sie als Kreise mit Initialen; ihre Namen stehen im Hinweis und für Screenreader daneben.
- Es folgt, wer antwortet; wen eine Antwort mit Namen erwähnt, sofern er der Konversation angehört (`@channel` und `@here` lassen niemanden folgen); und mit der ersten Antwort, wer die Ausgangsnachricht schrieb. Wer das Folgen abschaltet, folgt erst wieder, wenn er selbst antwortet, erneut erwähnt wird oder es wieder anschaltet. Folgen kann jeder, der der Konversation angehört, auch ohne zu schreiben.
- Der Lesestand je Thread ist die Sequenznummer der letzten gelesenen Antwort. Wer antwortet, hat bis dahin gelesen; wer durch eine Erwähnung folgt, beginnt vor dieser Antwort. Wie in der Konversation lässt sich der Stand zurücksetzen.
- Die Ansicht „Threads“ eines Space zeigt, welchen Threads jemand folgt, die mit der jüngsten Antwort zuerst. Ungelesen ist ein Thread, in dem nach dem eigenen Lesestand etwas steht; die Seitenleiste und der Space-Switcher zählen ungelesene Threads, nicht Antworten. Der Zähler eines Space im Space-Switcher ist die Summe aus ungelesenen Nachrichten und ungelesenen Threads. Ein Thread zählt nur, solange man seiner Konversation angehört und sie nicht stumm gestellt hat (seit M4, 3.14).
- Am Channel selbst zeigt eine Antwort nichts an: weder im Zähler noch als Markierung der Ausgangsnachricht. Wer einem Thread nicht folgt, sieht neue Antworten an der Zahl unter der Ausgangsnachricht.
- Benachrichtigungen über neue Antworten kommen mit M4 (3.14).

### 3.9 Reactions und Mentions

- Reactions: Unicode-Emoji, je Mitglied und Emoji einmal pro Nachricht, mit Zähler und Liste der Reagierenden.
- Mentions: `@mitglied`, `@channel` (alle Mitglieder der Konversation), `@here` (alle, die gerade online sind). Autovervollständigung im Eingabefeld.
- Verweise auf Channels mit `#channel`.
- Mentions und Channel-Verweise werden als IDs gespeichert, damit Umbenennungen alte Nachrichten nicht brechen.

Im Einzelnen (Vorschlag, in M3 so umgesetzt):

- Eine Reaction ist genau ein Emoji; der Server prüft seinen Aufbau wie beim Icon eines Space (5.7). Reagieren kann, wer die Konversation lesen kann und ihr angehört, auf Nachrichten und auf Antworten; nicht auf gelöschte Nachrichten und nicht in einem archivierten Channel. Dieselbe Reaction ein zweites Mal zu setzen oder eine zu entfernen, die es nicht gibt, ist kein Fehler.
- Eine Nachricht trägt höchstens 20 verschiedene Emoji; das nächste ist `429 limit_reached`. Wie viele Mitglieder dasselbe Emoji setzen, ist nicht begrenzt.
- Die Nachricht zeigt je Emoji die Zahl und ob man selbst so reagiert hat, in der Reihenfolge der ältesten Reaction, die je Emoji noch besteht. Wer reagiert hat, liefert eine eigene Liste, die blättert.
- Im Text steht eine Mention als Kennung: `<@Mitglieds-ID>`, `<@channel>`, `<@here>`, ein Verweis auf einen Channel als `<#Konversations-ID>`. Der Client zeigt dafür Namen und wandelt beim Schreiben um; im Eingabefeld sieht niemand eine Kennung. In Code (Codeblock und Code in der Zeile, wie die Darstellung sie zeigt) wandelt er nicht um: Dort geht hinaus und steht da, was getippt wurde.
- Der Server deutet Markdown nicht (3.7) und liest Kennungen deshalb überall im Text, auch in einem Codeblock. Die Nachricht nennt, wen sie erwähnt, mit dem heutigen Namen; eine Kennung, hinter der kein Mitglied des Space steht, bleibt Text. Ein Verweis auf einen Channel ist für den Server Text: Den Namen holt der Client, und wer den Channel nicht sehen darf, sieht keinen.
- Eine Nachricht erwähnt höchstens 50 Mitglieder mit Namen.
- `@channel` und `@here` darf in einem Channel verwenden, wer Owner oder Admin ist oder wem die Einstellung des Space es erlaubt (3.15); sonst lehnt der Server die Nachricht mit `403` ab, statt die Kennung still zu übergehen. Das gilt auch für Antworten, obwohl beide dort nur erreichen, wer dem Thread folgt (3.14). In Direktnachrichten darf es jeder.
- Als Mention zählt eine ungelesene Nachricht des Verlaufs, die das Mitglied mit Namen nennt oder alle meint; eigene Nachrichten zählen nicht, Antworten in Threads auch nicht (sie lassen stattdessen dem Thread folgen, 3.8). Wer mit Namen erwähnt wird, ohne der Konversation anzugehören, erfährt davon nichts. Für den Zähler gilt `@here` wie `@channel`; der Unterschied zeigt sich bei den Benachrichtigungen: `@here` benachrichtigt nur, wer in diesem Augenblick verbunden ist (3.14).
- Wird eine Nachricht bearbeitet, gelten die Mentions des neuen Textes. Eine gelöschte Nachricht verliert Mentions und Reactions.

### 3.10 Slash-Commands

- Beginnt die Eingabe mit `/`, zeigt das Eingabefeld die verfügbaren Commands mit Beschreibung und erwarteten Argumenten. Auswahl per Pfeiltasten und Enter.
- Ein Command wird nie als Nachricht gesendet. Ein unbekannter Command meldet einen Fehler am Eingabefeld, statt als Text im Channel zu landen. Ein Text, der mit `/` beginnen soll, wird mit `//` eingeleitet.
- Das Ergebnis ist eines von dreien: eine Wirkung ohne Ausgabe (etwa Beitritt), eine Antwort, die nur die ausführende Person sieht und die nicht gespeichert wird, oder eine normale Nachricht.
- Jeder Command prüft dieselben Rechte wie die entsprechende Aktion in der Oberfläche.

Eingebaute Commands in v1:

| Command | Wirkung |
|---|---|
| `/join #channel` | Öffentlichem Channel beitreten |
| `/leave` | Aktuelle Konversation verlassen |
| `/invite @mitglied` | Mitglied zur aktuellen Konversation hinzufügen |
| `/remove @mitglied` | Mitglied aus der aktuellen Konversation entfernen |
| `/topic Text` | Thema des Channels setzen |
| `/rename name` | Channel umbenennen |
| `/archive` | Channel archivieren |
| `/dm @mitglied [Text]` | Direktnachricht öffnen, optional gleich senden |
| `/mute`, `/unmute` | Benachrichtigungen der Konversation stumm oder laut |
| `/away`, `/active` | Eigenen Status setzen |
| `/who` | Mitglieder der Konversation anzeigen (nur für mich sichtbar) |
| `/search Begriff` | Suche mit Begriff öffnen |
| `/me Text`, `/shrug [Text]` | Nachricht in besonderer Form senden |
| `/help` | Alle Commands anzeigen (nur für mich sichtbar) |

Im Einzelnen (Vorschlag, in M3 so umgesetzt):

- Ein Command läuft über eine eigene Route der Konversation, in deren Eingabefeld er stand, und ruft dort dieselbe Fachlogik wie die Route, die dasselbe tut: mit deren Rechten und deren Fehlern. Einen Command, den es nicht gibt, beantwortet der Server mit `unknown_command`; fehlende oder falsche Argumente sind `invalid_request` am Text der Eingabe.
- Der Name zählt ohne Unterschied zwischen Groß- und Kleinschreibung und endet am ersten Leerraum.
- Mitglieder und Channels stehen in den Argumenten als Kennungen wie in einer Nachricht (3.9); das Eingabefeld setzt sie aus seiner Autovervollständigung ein. Das gilt für Commands, deren Argumente Mitglieder oder Channels nennen (`mentions`); jedem anderen schickt der Client den Text, wie er im Feld steht, sodass ein Name aus der Auswahlliste im Thema ein Name bleibt. Wird ein Command abgeschickt, bevor die Liste der Commands geladen ist, wartet er auf sie und gilt so lange als unterwegs: Vorher steht nicht fest, welches von beiden gilt. Scheitert ihr erster Abruf, geht er mit Kennungen hinaus, und der Server entscheidet; meldet der Browser, dass das Netz fehlt, ruht der Abruf, und der Command wartet weiter. Wer die Konversation vorher verlässt, findet den Command als Entwurf wieder. Einen Channel nimmt `/join` auch beim Namen, der im Space eindeutig ist. Ein Mitglied lässt sich nicht beim Namen nennen: Namen sind nicht eindeutig.
- `/invite` und `/remove` nehmen genau ein Mitglied, wie die Routen, die dasselbe tun: Mehrere auf einmal ließen offen, was gilt, wenn es bei einem scheitert. `/dm` nimmt so viele, wie eine Direktnachricht fasst, mit oder ohne Komma dazwischen. `/topic` ohne Text leert das Thema.
- Ein Command, der keine Argumente kennt (`/leave`, `/archive`, `/who`, `/away`, `/active`, `/help`), lehnt Text dahinter als `invalid_request` ab, statt ihn zu übergehen: `/archive später` archiviert nichts.
- `/me` sendet eine Nachricht der Art „Aktion“, die der Client mit dem Namen in einer Zeile zeigt; `/shrug` hängt ¯\\\_(ツ)\_/¯ an. Im Eingabefeld eines Threads sind beide eine Antwort dort.
- Die Antworten von `/who` und `/help` schreibt der Server, in der Sprache des Accounts: Eigene Commands eines Space werden später ebenso von außerhalb des Clients antworten. Niemand speichert sie. `/who` nennt die ersten 50 Mitglieder als Mentions und sagt, wie viele es darüber hinaus sind.
- Die Liste der Commands gehört zum Space und kommt mit Aufruf und Beschreibung in der Sprache des Accounts. Je Command sagt sie, ob seine Argumente Mitglieder und Channels nennen (`mentions`): Der Text von `/topic` und `/rename` ist kein Ort dafür. Sie blättert nicht; sie ist kurz.
- `/search` prüft den Begriff wie die Suche selbst (3.12) und gibt ihn zurück; der Client öffnet damit die Ansicht „Suche“. In der Konversation erscheint nichts, und gesucht wird erst dort (Vorschlag, M4). Ohne Begriff ist der Command `invalid_request`.
- `/mute` stellt die Konversation stumm, `/unmute` gibt ihr die Stufe zurück, die ihre Art von sich aus hat (3.14): Was vor dem Stummstellen gewählt war, merkt sich niemand, und ein Command sagt, was gelten soll (Vorschlag, M4). Beide kennen keine Argumente und antworten nicht; die Glocke in der Kopfzeile zeigt die neue Stufe.

Erweiterungspunkt, nicht v1: Mandanten definieren eigene Commands, die eine externe URL aufrufen. Das braucht ausgehende Aufrufe mit Signatur, Schutz gegen Aufrufe ins interne Netz und eine Identität für Antworten, also die Grundlage einer Integrationsplattform. Die Command-Liste kommt deshalb schon in v1 vom Server, damit eigene Commands später ohne Änderung am Client erscheinen.

### 3.11 Dateien

- Eine oder mehrere Dateien je Nachricht, per Auswahl, Drag-and-drop oder Einfügen aus der Zwischenablage.
- Maximal 100 MB je Datei; Speicherkontingent je Space (später vom Plan abhängig).
- Bilder werden mit Vorschaubild inline angezeigt, andere Dateien als Karte mit Name, Typ und Größe.
- Zugriff auf eine Datei hat nur, wer die Konversation lesen darf, in der sie geteilt wurde.
- Eine Datei ist erst abrufbar, wenn sie freigegeben ist. Bis dahin zeigt die Nachricht „wird geprüft“; eine blockierte Datei zeigt „blockiert“ und ist für niemanden abrufbar. Ablauf in 5.10.

Im Einzelnen (Vorschlag, M4):

- Höchstens 10 Dateien je Nachricht, jede höchstens 100 MiB groß und nicht leer; der Dateiname hat höchstens 255 Zeichen. Ein Mitglied meldet in einem Space höchstens 200 Dateien je Stunde an, zurückgenommene mitgezählt (Vorschlag, M5). Darüber lehnt der Server mit `rate_limited` ab und nennt in `Retry-After` die Zeit, bis die älteste der 200 eine Stunde alt ist: Anders als beim vollen Kontingent hilft Warten. Eine Nachricht mit Datei darf ohne Text sein, auch nach dem Bearbeiten.
- Der Dateiname kommt von der Platte der Person und wird deshalb nicht abgelehnt: Was in einem angezeigten Namen nicht stehen darf (5.7: Steuerzeichen, unsichtbare Zeichen, Marken, die die Schreibrichtung drehen), lässt der Server beim Anmelden weg, ebenso Schrägstriche. Aus `Rechnung‮fdp.exe` wird so `Rechnungfdp.exe` statt eines scheinbaren `Rechnungexe.pdf`. Bleibt nichts zu sehen übrig, fehlt der Name (Vorschlag, M4).
- Das Kontingent eines Space beträgt 5 GiB, solange es keine Pläne gibt. Es zählt jede Datei, die nicht gelöscht ist, auch eine blockierte (Vorschlag, M5); eine angemeldete, deren Inhalt noch aussteht, zählt eine Stunde lang mit. Danach ist die Anmeldung verfallen und lässt sich nicht mehr bestätigen, sonst ginge eine spät bestätigte Datei am Kontingent vorbei (Vorschlag, M4). Ist es erschöpft, lehnt der Server die Anmeldung mit `limit_reached` ab.
- Eine Datei wird für eine Konversation hochgeladen. Anhängen lässt sie sich nur dort, nur von der Person, die sie hochgeladen hat, und an genau eine Nachricht. Bis dahin sieht sie niemand sonst. Die hochladende Person kann sie vor dem Senden zurücknehmen; was nach 24 Stunden nicht gesendet ist, nimmt der Server zurück.
- In einem archivierten Channel lässt sich nichts hochladen.
- Mit der Nachricht gehen ihre Dateien: Wer die Nachricht löscht, löscht sie mit; dasselbe gilt für das Löschen des Channels und des Space. Abrufbar ist eine gelöschte Datei sofort nicht mehr, ihr Objekt wird 30 Tage später entfernt (7.4). Einzelne Dateien aus einer gesendeten Nachricht zu nehmen, ist in v1 nicht vorgesehen.
- Was eine Datei ist, liest der Server an ihrem Inhalt ab, nicht an ihrem Namen und nicht an dem, was der Browser nennt. Ein Vorschaubild bekommen PNG, JPEG, GIF und WebP bis 25 MB, deren entpacktes Bild höchstens 100 MB Arbeitsspeicher braucht; der Server rechnet das am Kopf des Bildes aus Pixeln und Farbtiefe, bevor er es entpackt (Vorschlag, M4). Das sind 25 Megapixel bei 8 Bit je Kanal mit Alphakanal, halb so viele bei 16 Bit je Kanal; ein JPEG in mehreren Durchgängen (progressiv) hält zusätzlich seine Koeffizienten und darf deshalb nur etwa ein Fünftel so viele Pixel haben wie ein gewöhnliches. Ob es das ist, liest der Server an derselben Stelle wie der Decoder. Bei WebP zählt die Datei selbst zu den 100 MB, weil der Decoder neben den Pixeln eine Kopie der komprimierten Daten hält, und es zählt, wie das Bild gespeichert ist, nicht was sein Kopf nennt: Ein Vorschaubild bekommt es nur verlustbehaftet gespeichert und, wenn es einen Alphakanal hat, mit unkomprimiertem. Der Decoder für verlustfreie Bilder, der auch einen komprimierten Alphakanal entpackt, hält Tabellen, deren Zahl kein Kopf verrät, bis um die 140 MB bei jeder Bildgröße (Vorschlag, M4). Ein animiertes WebP bekommt ebenfalls keines, weil der Decoder nur Einzelbilder liest. Ein WebP ohne Vorschaubild bleibt eine Datei zum Herunterladen, die sich wie jedes Bild im neuen Tab öffnen lässt. Das Vorschaubild passt in 720 × 540 Pixel, folgt der Ausrichtung, die eine Kamera vermerkt hat, und zeigt von einem animierten GIF das erste Bild. Ein Klick darauf öffnet das Original in einem neuen Tab. Alles andere, auch SVG, HTML und PDF, liefert der Objektspeicher nur als Download aus (4.2).
- Der Client lädt mehrere Dateien nebeneinander hoch und zeigt je Datei den Fortschritt. Senden wartet, bis alle hochgeladen sind; ein gescheiterter Upload lässt sich wiederholen oder entfernen. Was im Eingabefeld hängt, übersteht den Wechsel der Konversation, aber nicht das Neuladen der Seite.

Zum Virenscan im Einzelnen (Vorschlag, M5):

- Einen Fund erfährt die Person, die die Datei hochgeladen hat, auf allen Geräten: ein Hinweis mit dem Namen der Datei und dem Grund. Alle anderen sehen an der Nachricht nur „blockiert“. Hängt die Datei noch am Eingabefeld, steht sie dort als blockiert und hält das Senden auf, bis die Person sie entfernt; so bekommt sie niemand sonst zu sehen. Wer schneller sendet als der Scan, schickt sie mit, und die Nachricht zeigt sie danach als blockiert.
- Eine Datei, in die der Scanner nicht hineinsehen kann (ein verschlüsseltes Archiv, eines, das entpackt mehr enthält, als er prüft), wird mit dem Hinweis „nicht geprüft“ freigegeben und bekommt kein Vorschaubild: Ein Bilddekoder läse, was niemand geprüft hat. Dasselbe gilt für jede Datei einer Umgebung ohne Scanner.

### 3.12 Suche

- Volltextsuche über Nachrichten und Dateinamen eines Space.
- Treffer nur aus Konversationen, die das suchende Mitglied lesen darf.
- Filter: Konversation, Verfasser, Zeitraum, „hat Datei“.
- Schnellwechsler (Cmd/Strg+K) für Channels, Personen und Spaces.

Im Einzelnen (Vorschlag, M4):

- Gefunden werden Nachrichten, die nicht gelöscht sind, über die Wörter ihres Textes und die Namen ihrer Dateien: im Verlauf und in Threads, in Channels (auch archivierten) und Direktnachrichten. Den Inhalt von Dateien durchsucht die Suche nicht.
- Lesen darf ein Mitglied, was in Konversationen steht, denen es angehört; nur dort sucht die Suche. Ein öffentlicher Channel, dem es nicht beigetreten ist, gehört nicht dazu: Wer dort suchen will, tritt bei. Verlässt jemand eine Konversation, findet er ihre Nachrichten nicht mehr.
- Eine Anfrage hat höchstens 200 Zeichen. Alle ihre Wörter müssen vorkommen, in beliebiger Reihenfolge und in jeder Form ihres Wortstamms: „Bericht“ findet auch „Berichte“. Ein Text in Anführungszeichen steht als Wortfolge, `or` zwischen zwei Wörtern lässt eines genügen, ein Minus vor einem Wort schließt es aus. Groß- und Kleinschreibung zählen nicht. Füllwörter der Suchsprache („der“, „und“) zählen nicht mit; eine Anfrage nur aus ihnen findet nichts.
- Die Suche findet ganze Wörter. Wortteile, Tippfehler und die Glieder eines zusammengesetzten Wortes findet sie nicht: „Bericht“ findet „Quartalsbericht“ nicht. Der Name einer Datei zählt als Ganzes und in den Teilen zwischen seinen Trennzeichen: `Quartalsbericht_2026-Q3.final.pdf` findet sich unter „Quartalsbericht“, „2026“, „Q3“, „final“ und „pdf“.
- Eine Mention steht im Text als Kennung (3.9); nach dem Namen eines erwähnten Mitglieds oder Channels lässt sich deshalb nicht suchen. Wer geschrieben hat, grenzt der Filter „Verfasser“ ein. Er bietet die ersten 20 Mitglieder nach Namen an, auch deaktivierte; ein Suchfeld darüber grenzt sie auf dem Server ein (Vorschlag, M5).
- Treffer stehen nach ihrer Zeit, der jüngste zuerst, nicht nach einem Maß für die Güte: In einem Chat zählt meist, was zuletzt gesagt wurde, und die Reihenfolge bleibt beim Blättern stabil. Die Liste blättert wie jede andere (5.7).
- Filter: eine Konversation, der man angehört (ein öffentlicher Channel, dem man nicht angehört, ist `forbidden`, alles andere `not_found`, wie beim Lesen); ein Mitglied als Verfasser; ein Zeitraum; nur Nachrichten mit Datei. Die API nimmt für den Zeitraum zwei Zeitpunkte, „ab“ eingeschlossen und „bis“ ausgeschlossen. Die Oberfläche fragt nach zwei Tagen im Kalender der Person, beide eingeschlossen.
- Ein Treffer ist die Nachricht, wie der Verlauf sie zeigt, mit ihren Dateien; dazu nennt der Server die Wörter ihres Textes, die zur Anfrage gepasst haben, höchstens 20. Die Oberfläche hebt sie hervor, nicht in Code und nicht in Mentions, und führt vom Treffer zum Permalink der Nachricht; eine Antwort öffnet ihren Thread (3.16).
- Die Suchsprache eines Space ist Deutsch oder Englisch. Ein neuer Space sucht in der Sprache der Person, die ihn anlegt; wer die Einstellungen des Space ändern darf (3.3), stellt sie um. Danach schreibt ein Job den Index des Space neu (5.9). Bis er fertig ist, finden sich ältere Nachrichten zum Teil noch nicht unter den Wortformen der neuen Sprache; neue und bearbeitete Nachrichten stehen sofort richtig darin.
- Die Ansicht „Suche“ steht in der Seitenleiste des Space. Gesucht wird mit dem Absenden, ein Filter wirkt sofort. Jedes Absenden sucht neu, auch dieselbe Anfrage noch einmal; ein Datumsfeld übernimmt einen Tag erst, wenn er vollständig ist. In der offenen Suche führt das Tastenkürzel ins Suchfeld, Anfrage und Filter bleiben. Anfrage und Filter stehen in der Adresse (`q`, `in`, `by`, `since`, `until`, `files`): Eine Suche übersteht das Neuladen, lässt sich als Link weitergeben, und „zurück“ führt zur vorigen. Die Treffer bleiben, wie sie beim Suchen waren; neue Nachrichten erscheinen erst mit der nächsten Suche.
- Wer zu oft in kurzer Zeit sucht, wird gebremst (5.7, M5).

### 3.13 Presence, Tipp-Anzeige, Lesestand

- Status je Mitglied: online, abwesend (nach 10 Minuten ohne Aktivität oder von Hand), offline.
- Tipp-Anzeige je Konversation und Thread: „Anna tippt …“, bei mehr als drei Personen „Mehrere Personen tippen …“. Technik in 5.8.
- Lesestand je Mitglied und Konversation, synchron über alle Geräte und Tabs. Daraus ergeben sich Ungelesen-Markierung, Mention-Zähler und die Trennlinie „Neu“ im Verlauf.
- Konversation als ungelesen markieren.

Status im Einzelnen (Vorschlag, in M3 so umgesetzt): Online ist, wer mit mindestens einem Tab verbunden ist und dort in den letzten zehn Minuten etwas getan hat (Maus, Tastatur, Berührung, bei sichtbarem Fenster). Abwesend ist, wer verbunden ist, aber so lange nichts getan hat oder sich von Hand abwesend gemeldet hat. Offline ist, wer nicht verbunden ist; das zeigt sich wenige Sekunden nach dem Schließen des letzten Tabs, damit ein Neuladen der Seite niemanden kurz verschwinden lässt. Der Status gilt je Space und ist für alle Mitglieder des Space sichtbar, für niemanden sonst. Er wird nirgends gespeichert, es gibt also kein „zuletzt online“.

Von Hand abwesend (Vorschlag, in M3 so umgesetzt): Die Angabe gehört zur Mitgliedschaft, gilt also je Space, und bleibt, bis das Mitglied sie zurücknimmt, auch über eine Abmeldung hinweg. Sie macht aus „online“ „abwesend“; wer nicht verbunden ist, ist offline. Setzen kann sie nur das Mitglied selbst, über die Statusanzeige im Kopf der Seitenleiste oder `/away` und `/active`.

Im Einzelnen (Vorschlag, in M2 so umgesetzt): Der Lesestand ist die Sequenznummer der letzten gelesenen Nachricht; ungelesen ist, was danach kommt. Als ungelesen markieren heißt, ihn zurückzusetzen. Eine gelöschte Nachricht zählt weiter mit: Was als neu gezählt wurde, verschwindet nicht nachträglich aus dem Zähler. Der Zähler im Space-Switcher ist die Summe über die Konversationen des Space, denen jemand angehört; seit M4 ohne die, die das Mitglied stumm gestellt hat (3.14). Seit M3 nennt er daneben, in wie vielen ungelesenen Nachrichten das Mitglied erwähnt ist (3.9) und wie viele gefolgte Threads Ungelesenes haben (3.8); beides liefert auch jede Konversation beziehungsweise die Ansicht „Threads“ selbst.

Im Web-Client (Vorschlag, in M2 so umgesetzt):

- Eine Konversation öffnet sich an der ersten ungelesenen Nachricht, über einen Permalink an dessen Nachricht, sonst am Ende. Die Trennlinie „Neu“ steht, wo der Lesestand beim Öffnen war, und wandert beim Lesen nicht mit.
- Gelesen ist, was am unteren Ende sichtbar war, während das Fenster sichtbar und im Vordergrund ist. Ein Tab im Hintergrund liest nichts. Der Client meldet den Stand kurz verzögert und nie rückwärts.
- „Als ungelesen markieren“ setzt den Stand vor die gewählte Nachricht. Er bleibt dort, bis die Person in der Konversation weiterblättert, sendet oder sie neu öffnet.
- Aufeinanderfolgende Nachrichten derselben Person innerhalb von fünf Minuten stehen als Gruppe unter einem Namen.

### 3.14 Benachrichtigungen

- Auslöser in der Voreinstellung: Direktnachrichten, Mentions, Antworten in Threads, denen man folgt. Sonstige Channel-Nachrichten erzeugen nur die Ungelesen-Markierung.
- Je Konversation einstellbar: alles, nur Mentions, stumm.
- Kanäle: Browser-Benachrichtigung bei offenem, aber nicht fokussiertem Tab; Web Push bei geschlossenem Tab; E-Mail, wenn etwas nach 15 Minuten noch ungelesen ist und kein Client aktiv war (gebündelt, nicht eine Mail je Nachricht).
- Jeder Kanal lässt sich je Account abschalten.

Im Einzelnen (Vorschlag, in M4 so umgesetzt):

- Die Stufe gehört zur Mitgliedschaft in der Konversation und gilt auf allen Geräten. Von sich aus meldet eine Direktnachricht alles und ein Channel nur Mentions. Gespeichert wird nur eine Wahl, die davon abweicht: Wer nichts gewählt hat, folgt der Voreinstellung, auch wenn sie sich einmal ändert. Wählen lässt sich die Stufe an der Glocke in der Kopfzeile der Konversation und mit `/mute` und `/unmute` (3.10).
- Wen eine neue Nachricht etwas angeht, bestimmt ein Job nach dem Senden (5.9). Es gilt der erste Grund, der zutrifft: Die Nachricht nennt das Mitglied mit Namen; sie ist eine Antwort in einem Thread, dem es folgt; sie spricht mit `@channel` alle an oder mit `@here` alle, die in diesem Augenblick verbunden sind (online oder abwesend); das Mitglied will in der Konversation alles hören. Die eigene Nachricht geht ihre Verfasserin nichts an.
- Eine Antwort in einem Thread geht nur an, wer dem Thread folgt; wen sie mit Namen nennt, der folgt ihm damit schon (3.8). `@channel` und `@here` erweitern das in einer Antwort nicht auf den Channel, und die Stufe „alles“ gilt für Antworten nicht (Vorschlag, M4): Antworten zählen nicht am Channel (3.8), und einen Lesestand im Thread hat nur, wer ihm folgt. Verwenden darf `@channel` und `@here` in einer Antwort trotzdem nur, wer es auch im Channel darf (3.9). Eine bearbeitete Nachricht benachrichtigt niemanden neu, auch wenn sie jetzt jemanden nennt; wird eine Nachricht gelöscht, verschwinden ihre Benachrichtigungen.
- Stumm heißt: keine Benachrichtigung auf irgendeinem Weg, auch nicht, wenn die Nachricht das Mitglied nennt oder in einem Thread steht, dem es folgt. Das gilt auch rückwirkend: Wer eine Konversation stumm stellt, bekommt zu dem, wovon er dort schon benachrichtigt wurde, weder einen Push noch eine E-Mail. Die Konversation zeigt in der Seitenleiste keinen Zähler für Ungelesenes und zählt nicht zum Ungelesenen des Space, auch nicht mit den Threads, denen das Mitglied dort folgt: Sie fehlen in der Zahl der ungelesenen Threads des Space, an der Space-Leiste wie am Eintrag „Threads“ der Seitenleiste (Vorschlag, M4). Erwähnungen zählen weiter (3.9), und wer die Konversation öffnet, findet die Trennlinie „Neu“, wo er aufgehört hat. Danach richten sich auch der Schnellwechsler und das Kürzel zur nächsten ungelesenen Konversation: Eine stumme zählt dort nur mit einer Erwähnung.
- Je Mitglied und Nachricht gibt es höchstens eine Benachrichtigung. Sie gilt, solange die Nachricht ungelesen ist, und wird nach 30 Tagen entfernt. Benachrichtigt werden nur aktive Mitglieder, die der Konversation angehören; wer mit Namen erwähnt wird, ohne ihr anzugehören, erfährt nichts (3.9).
- Die drei Wege, bei einem neuen Account alle eingeschaltet:
  - **Im Browser:** Jede offene Seite des Mitglieds hört von der Benachrichtigung (5.8) und zeigt sie, wenn der Browser es erlaubt, der Schalter an ist und ihr Fenster nicht den Fokus hat.
  - **Web Push:** Ist das Mitglied nicht verbunden und hat sich einer seiner Browser dafür angemeldet, weckt der Server diese Browser. Ein Push trägt keine Nutzlast: Er weckt nur den Service Worker des Clients, der mit der Session des Browsers bei der API fragt, was neu ist. So läuft nichts aus einer Nachricht über einen Push-Dienst, und der Server hält keine Schlüssel von Browsern.
  - **E-Mail:** Ist das Mitglied nicht online (abwesend oder nicht verbunden), merkt der Job die Benachrichtigung für eine E-Mail vor. 15 Minuten später fasst eine E-Mail je Mitglied und Space zusammen, was davon noch ungelesen ist: je Konversation, wie viele Erwähnungen, Antworten oder Nachrichten warten, höchstens 20 Zeilen, mit einem Link in den Space. Was geschrieben wurde, steht nicht darin; es bleibt hinter der Anmeldung. Ist das Mitglied in dem Augenblick online, entfällt die E-Mail: Es sieht die Zähler. „Kein Client aktiv“ ist damit eine Näherung aus zwei Augenblicken, dem der Nachricht und dem der E-Mail; was dazwischen war, prüft niemand.
- Was eine Benachrichtigung zeigt, schreibt der Server, in der Sprache des Accounts und ersatzweise des Browsers: als Titel, wer wo schrieb („Anna in #allgemein (Space)“, bei einer Antwort „im Thread in“, bei einer Direktnachricht ohne Ort), als Text den Anfang der Nachricht auf einer Zeile, höchstens 200 Zeichen, mit Namen statt Kennungen und so, wie er getippt wurde. Eine Nachricht ohne Text nennt ihre Dateien. Die API gibt das nur dem Mitglied, das benachrichtigt wurde, und nur, solange es die Nachricht gibt und es der Konversation angehört.
- Antwortet der Speicher der Presence nicht, gilt ein Mitglied als nicht verbunden: `@here` erreicht es dann nicht, Push und E-Mail schon. Lieber erfährt jemand doppelt von einer Nachricht als gar nicht.
- Grenzen: Eine Nachricht benachrichtigt jeden, den sie mit Namen nennt, und von den übrigen höchstens 10 000 Mitglieder, die ersten nach ihrer Kennung; für Web Push merkt sich der Server je Account die 20 zuletzt angemeldeten Browser.

Im Web-Client (Vorschlag, in M4 so umgesetzt):

- Benachrichtigungen zeigt der Client nur über seinen Service Worker (5.12): Ohne ihn zeigt ein Telefon keine, und nur er öffnet die Anwendung beim Klick. Ein Browser ohne Service Worker (privates Fenster, Richtlinie) bekommt keine; alles andere läuft. Das Profil nennt ihn dann einen Browser, der keine zeigen kann, was immer die Person ihm erlaubt hat. Lag es nur am Laden, versucht die Seite es nach einer Minute wieder.
- Der Browser fragt nach der Erlaubnis erst auf einen Klick, nie von selbst: im Profil unter „Dieser Browser“ oder in der Leiste über dem Inhalt. Im Profil steht auch, ob er sie verweigert und ob Web Push für ihn eingerichtet ist.
- Die Leiste lädt zum Erlauben ein (Vorschlag, M5). Sie steht da, solange dieser Browser noch nicht gefragt wurde und die Person im Profil Benachrichtigungen im Browser oder per Web Push will, mit „Erlauben“ und „Ausblenden“. Ausgeblendet bleibt sie in diesem Browser weg, bis sich die Person abmeldet; erlauben lässt es sich weiter im Profil. Mit der Antwort des Browsers verschwindet sie; hat die Person verboten, sagt ein Hinweis, wo sie es ändert. Hatte die Leiste den Fokus, geht er an das nächste bedienbare Element, wie mit Tab.
- Die drei Schalter stehen im Profil und werden mit ihm gespeichert. Sie gelten für den Account; die Erlaubnis und die Anmeldung für Web Push gelten für den Browser.
- Eine offene Seite zeigt höchstens eine Benachrichtigung je anderthalb Sekunden, die neueste; was dazwischen kam, zeigen die Zähler. Ob die Person eine will, prüft die Seite in dem Augenblick, in dem sie sie zeigt, nicht nur beim Eintreffen: Wer inzwischen hinsieht oder den Schalter umgelegt hat, bekommt keine mehr. Dazu fragt sie neben dem Text jedes Mal den Account neu: Den Schalter kann ein anderer Tab umgelegt haben, und davon hört sie sonst nichts. Abschalten wirkt so mit der nächsten Benachrichtigung in jedem Tab; wieder einschalten wirkt in einem anderen Tab erst, wenn er den Account neu lädt, also beim nächsten Besuch. Den Text holt die Seite mit einem einzigen Versuch: In einem Tab im Hintergrund ruhte jede Wiederholung, bis er wieder vorn ist. Lässt er sich nicht holen, sagt die Benachrichtigung nur, dass es Neues gibt, es sei denn, zur Nachricht steht schon eine da. Mehrere Tabs ohne Fokus zeigen sie je für sich, und der Browser ersetzt Benachrichtigungen zur selben Nachricht durcheinander, sodass eine stehen bleibt. Abgestimmt wird zwischen den Tabs nicht: Sitzt die Person vor einem Fenster der Anwendung, zeigt ein anderer Tab ohne Fokus die Benachrichtigung trotzdem.
- Jede offene Seite meldet dem Service Worker, wovon sie gehört hat und wer angemeldet ist. Er merkt sich im Speicher des Browsers, welche Benachrichtigungen das Gerät kennt (die letzten 100, nur Kennungen und Zeitpunkte), und eine Zeitgrenze, vor der alles als alt gilt. Ein einzelner Stand („bis zu dieser Nachricht“) reichte nicht: Benachrichtigungen entstehen nicht in der Reihenfolge ihrer Nachrichten, weil der Job zu einer älteren Nachricht später an die Reihe kommen kann, und die zu ihr würde nie gezeigt.
- Ein Push liest die 20 neuesten ungelesenen Benachrichtigungen des Accounts und zeigt, was das Gerät davon nicht kennt: höchstens fünf, die neuesten, in der Reihenfolge ihres Entstehens. Der erste Push eines Geräts zeigt nur die neueste, nicht alles, was sich angesammelt hat; was er sonst vorfand, gilt als bekannt, und was darüber hinaus ungelesen ist, als alt. Findet ein Push nichts Neues, weil er einem folgt, der es schon gezeigt hat (5.9), stellt er die neueste Benachrichtigung noch einmal hin, an ihre alte Stelle und ohne neues Signal: Browser verlangen zu jedem Push eine. Ist inzwischen alles gelesen, zeigt er nichts (9). Erfährt der Worker nicht, was neu ist (kein Netz, Session abgelaufen), sagt er nur, dass es Neues gibt; fehlt nur der Text zu einer Nachricht, sagt er es zu ihr, sodass der Klick sie findet, und sie gilt als gezeigt. Jeder Abruf des Workers hat eine Frist von fünf Sekunden. Was der Worker tut, tut er nacheinander: Zwei Pushes kurz hintereinander zeigen nichts doppelt, und eine Abmeldung überholt keinen Push, der noch zeigt.
- Der Klick auf eine Benachrichtigung fragt alle offenen Fenster der Anwendung zugleich, ob sie die Nachricht öffnen können. Jede Seite antwortet sofort mit ja oder nein; ein Fenster, das binnen einer halben Sekunde nicht antwortet (ohne Anmeldung, noch am Laden), gilt als nein. Der Worker bittet das erste, das kann, das Fenster mit Fokus zuerst, und holt es nach vorn; kann keines, öffnet er ein neues am Permalink der Nachricht. Die Frist bleibt unter der Sekunde, die Browser dem Worker nach einem Klick dafür lassen.
- Mit der Abmeldung vergisst der Browser, was er zu dem Account wusste: Der Worker löscht, was er sich gemerkt hat, und schließt, was er noch zeigt, und der Browser meldet sich bei seinem Push-Dienst ab. Meldet sich an dem Browser jemand anderes an, ohne dass der frühere Account sich abgemeldet hat (seine Session lief ab), tut der Worker dasselbe, sobald die Seite ihm den neuen Account nennt.
- Mit Erlaubnis und Schalter meldet sich der Browser bei seinem Push-Dienst an und nennt dem Server die Adresse; fällt eines von beiden weg, meldet er sich ab. Die Adresse gehört zur Session: Sie endet mit der Abmeldung, und nach jeder Anmeldung nennt der Browser sie neu. Wechselt der Schlüssel des Servers, meldet sich der Browser beim nächsten Öffnen neu an. Scheitert die Anmeldung, sagt das Profil, woran es lag: am Push-Dienst des Browsers, der ablehnt oder binnen 15 Sekunden nicht antwortet, oder am Server, dann mit der Referenz seiner Antwort. Die Person kann es dort noch einmal versuchen; antwortet der Server nur gerade nicht, versucht der Browser es zweimal von selbst. Abgemeldet ist der Browser, sobald sein Push-Dienst es weiß: Erfährt der Server nichts davon, vergisst er die Adresse mit dem nächsten Push.
- Eine stumme Konversation trägt in der Seitenleiste ein Zeichen und hebt sich nie als ungelesen hervor; ihr Name bleibt lesbar wie jeder andere. Im Schnellwechsler trägt ihre Zahl das Zeichen der Erwähnungen: Nur die meldet sie.

### 3.15 Space-Verwaltung

- Mitgliederliste mit Rolle und Status, Rollen ändern, deaktivieren, entfernen. Die Liste zeigt aktive und deaktivierte Mitglieder; entfernte bleiben einzeln abrufbar, weil Geschriebenes auf sie verweist. Sie lässt sich über einen Teil des Namens durchsuchen, ohne Unterschied zwischen Groß- und Kleinschreibung (Vorschlag, M3): Auswahllisten und die Autovervollständigung für Mentions fragen so den Server, statt die ganze Liste zu laden. Seit M5 (Vorschlag) filtert sie dazu nach Status (`status`) und auf die, die einer Konversation nicht angehören (`outside`, nur für eine Konversation, die man sehen darf): So bieten die Auswahl für eine Direktnachricht und „Hinzufügen“ im Channel genau die an, die sich wählen lassen, Seite für Seite. Die Mitglieder eines Channels tragen ihre Rolle im Space, damit ihre Liste nicht die des Space braucht.
- Einstellungen: Name, Icon (Emoji und Bild), Standard-Channels, wer einladen darf, wer Channels anlegen darf, wer `@channel` verwenden darf.
- Audit-Ereignisse (Rollenwechsel, Einladungen, Löschungen, Einstellungsänderungen, blockierte Dateien, Exporte) werden ab v1 aufgezeichnet. Eine Oberfläche dafür kommt später.
- Export (Vorschlag, M5): Owner laden in den Einstellungen eine JSON-Datei mit Einstellungen und Icon, allen Mitgliedern samt E-Mail-Adresse, auch den deaktivierten und früheren, den öffentlichen Channels und den Konversationen, denen sie angehören, je mit Mitgliedern, Nachrichten, Antworten, Reactions und den Angaben zu den Dateien, dazu dem Audit-Protokoll. Private Channels und Direktnachrichten anderer fehlen, denn auch für Owner sind sie nicht vorhanden (3.3). Gelöschte Nachrichten und Channels fehlen ebenso. Die Dateien selbst stehen als Verweis auf die API darin: Abrufen kann sie, wer die Konversation lesen kann, solange der Space nicht gelöscht ist. Ein gelöschter Space lässt sich exportieren, bis er endgültig entfernt ist, seine Dateien dann ohne Verweis; ebenso in der Auskunft (3.1). Jeder Export steht im Audit-Protokoll, und wer während des Exports die Rolle Owner verliert, bekommt keine weitere Seite.

### 3.16 Oberfläche

- Aufbau: Space-Leiste links außen, daneben Seitenleiste mit Channels und Direktnachrichten, in der Mitte der Verlauf mit Eingabefeld, rechts bei Bedarf Thread oder Details. Die Breiten der Spalten sind verstellbar.
- Deutsch und Englisch von Beginn an, Texte ausgelagert.
- Helles und dunkles Farbschema.
- Vollständig per Tastatur bedienbar, Tastenkürzel einsehbar und anpassbar; Ziel WCAG 2.1 AA.
- Unterstützt werden die aktuellen Versionen von Chrome, Firefox, Safari und Edge. Nutzbar auf Tablet-Breite; für Smartphones nicht optimiert.

Im Web-Client (Vorschlag, in M3 so umgesetzt):

- Die Seitenleiste ist 256 px breit und lässt sich zwischen 208 und 416 px ziehen. Die Thread-Spalte beginnt mit 400 px und reicht von 320 px bis 60 % der Fläche neben der Seitenleiste. Die Breiten merkt sich der Browser je Account, als Anteil an der Fläche: In einem anders breiten Fenster stehen die Spalten im selben Verhältnis, innerhalb ihrer Grenzen. Unter 768 px Fensterbreite steht die Seitenleiste über dem Inhalt, und ein offener Thread ersetzt die Konversation, statt neben ihr zu stehen.
- Der offene Thread steht in der Adresse (`?thread=<Nachricht>`): Er übersteht das Neuladen und lässt sich als Link weitergeben. Der Permalink einer Antwort führt in ihren Thread und hebt sie dort hervor. Geht auf dem Permalink einer Nachricht ein Thread auf oder zu, bleibt die Nachricht in der Adresse, und der Verlauf steht, wo er stand.
- Tastenkürzel der Vorgabe: Schnellwechsler `Mod+K`; vorige und nächste Konversation der Seitenleiste `Alt+↑` und `Alt+↓`, mit Umschalt nur zu denen mit Ungelesenem; Ansicht „Threads“ `Mod+Umschalt+Y`; Ansicht „Suche“ `Mod+Umschalt+F` (seit M4); Kürzel-Dialog `Mod+/`. `Mod` ist Strg, auf dem Mac die Befehlstaste. Sie wirken auch aus dem Eingabefeld heraus. Im Kürzel-Dialog lässt sich jedes neu belegen oder entfernen; eine Kombination, die schon vergeben ist, nimmt er nicht an, ebenso wenig eine Taste ohne Strg oder Befehlstaste (die Funktionstasten ausgenommen): Sie löste beim Schreiben aus. Alt genügt nur mit einer Taste, die nichts schreibt (Pfeile, Enter, Tab): Mit einem Buchstaben schreibt Alt auf dem Mac ein Zeichen oder beginnt einen Akzent, AltGr unter Windows ebenso. Auch die Vorgabe kommt beim Zurücksetzen nur zurück, solange kein anderes Kürzel sie belegt. Eine eigene Belegung ist eine einzelne Kombination, keine Folge, und liegt im Browser je Account statt in der Datenbank: Sie hängt an der Tastatur des Geräts.
- Der Schnellwechsler zeigt die eigenen Konversationen des Space, zu einer Eingabe auch Mitglieder (die Direktnachricht mit ihnen öffnet oder entsteht), öffentliche Channels, denen man nicht angehört, und die anderen Spaces. Solange die Suche beim Server läuft, sagt er das, statt „keine Treffer“ zu melden; scheitert sie, steht der Fehler über dem, was er ohne sie zeigt. Wer per Tastatur zu einer Konversation wechselt, schreibt dort weiter: Ihr Eingabefeld hat danach den Fokus.
- Die Statusanzeige im Kopf der Seitenleiste zeigt die eigene Angabe (aktiv oder abwesend), nicht den Status, den der Server nach zehn Minuten ohne Aktivität daraus macht.

## 4. Nichtfunktionale Anforderungen

### 4.1 Lastannahmen und Zielwerte

Die Werte sind bestätigt und bestimmen, worauf Lasttests und Betrieb ausgelegt werden.

| Kenngröße | Zielwert v1 |
|---|---|
| Gleichzeitig verbundene Clients | 10.000; mehr durch zusätzliche Pods, ohne Umbau |
| Mitglieder je Space | bis 10.000 |
| Mitglieder je Channel | bis 10.000 |
| Zustellzeit vom Senden bis zur Anzeige bei Empfängern (p95) | unter 300 ms |
| Antwortzeit lesender API-Aufrufe (p95) | unter 200 ms |
| Verfügbarkeit | 99,9 % im Monat |
| Maximaler Datenverlust / Wiederanlaufzeit | 5 Minuten / 1 Stunde |
| Rolling Update | ohne sichtbare Unterbrechung; Clients verbinden sich selbstständig neu |

**Lasttests** (Vorschlag, M5). `task test:load` misst gegen den lokalen Cluster, mit einem eigenen Programm (`apps/server/cmd/nacho-load`, `apps/server/internal/loadtest`):

- Ein neuer Space, dessen Mitglieder alle im Standard-Channel sind, jedes mit einer offenen Verbindung über den Ingress, wie ein Browser sie hält: Cookie und Origin, danach `activity` und `focus` auf den Channel (5.8). Angemeldet werden die Mitglieder ohne Keycloak: Das Programm schreibt Accounts und Sessions in die Datenbank, mit den Abfragen, die `api` nach einer Anmeldung nutzt. Die Accounts bleiben für den nächsten Lauf; die Sessions enden, der Space wird gelöscht.
- Einige Mitglieder schreiben in den Channel, andere lesen: den Verlauf, die Liste der Konversationen, eine Seite der Mitglieder, eine Suche. Auf Wunsch schreibt der Owner zwischendurch an `@channel` (`-mention-every`).
- Gemessen wird vom Senden, bis die Nachricht auf jeder Verbindung ist, die Dauer jedes lesenden Aufrufs und, bei `@channel`, vom Senden, bis jedes andere Mitglied von der Benachrichtigung hört. Bestanden heißt: jede Verbindung offen und keine verloren, alles zugestellt, kein Fehler; mit `-strict` zusätzlich die Zielwerte der Tabelle.
- Das Programm läuft in einem Container im Docker-Netz von kind und spricht den Knoten direkt an: Docker Desktop leitet nur etwa 1000 Verbindungen zum Laptop weiter (`VpnKitMaxConnections`). Die Datenbank erreicht es über eine Port-Weiterleitung.

Gemessen am 6. Dezember 2026, lokal: ein Knoten kind unter Docker Desktop, Last und Cluster auf demselben Laptop, je eine Minute. Die Werte zeigen die Größenordnung, nicht, was eine Produktionsumgebung leistet.

| Verbindungen | Pods `realtime` | Last je Sekunde | Zustellung p95 | Lesen p95 | Ergebnis |
|---|---|---|---|---|---|
| 2000 | 1 | 10 Nachrichten, 40 lesende Aufrufe | 24 ms | höchstens 6 ms | bestanden |
| 10 000 | 1, ohne Grenze | 5 Nachrichten, 20 lesende Aufrufe | 418 ms | höchstens 64 ms | Der Pod stieß an seine Grenze von 1 GiB und wurde beendet, alle Verbindungen brachen ab: Anlass für die Grenze je Pod (5.8) |
| 6000 | 1, Grenze 5000 | 5 Nachrichten, 10 lesende Aufrufe | 62 ms | höchstens 32 ms | 5000 offen, 1000 mit `503` abgewiesen, wie gewollt |
| 10 000 | 5 | 5 Nachrichten, 20 lesende Aufrufe | 124 ms | höchstens 101 ms | bestanden |
| 10 000 | 5 | dazu alle zehn Sekunden `@channel` | 170 ms | höchstens 143 ms | bestanden; jede der sechs Nachrichten benachrichtigte 9999 Mitglieder, p50 0,9 s, p95 2,0 s bis zum letzten |

- Eine Verbindung kostet `realtime` rund 120 KB Arbeitsspeicher (bei 4000 Verbindungen 485 MB belegt, gut 8000 Goroutinen). Lebendig sind davon nur etwa 30 KB und zwei Stacks, wie ein Heap-Profil im Test zeigt; der größte Posten ist der Puffer für 256 wartende Events. Den Rest hält die Speicherbereinigung als Spielraum, solange keine Grenze sie drängt. Daraus die Grenze von 5000 je Pod, mit Luft für Stöße, und das Ziel der Autoskalierung von 2000 im Beispiel für Produktion (5.8, 7.1).
- `message_notify` braucht für eine gewöhnliche Nachricht im Mittel 32 ms; für `@channel` an 10 000 Mitglieder 1,2 bis 2,2 s, in 20 Transaktionen zu 500 (5.9). Der Speicher der Anwesenheit scheiterte bei 10 000 Verbindungen nie, und kein Browser wurde als zu langsam getrennt.
- Nicht gemessen: große Datenmengen (die Suche lief über wenige hundert Nachrichten), Threads mit vielen Folgenden, Beitritte und Austritte unter Last, Dateien, mehrere Knoten und echte Netze. Die Zielwerte der Tabelle gelten erst als belegt, wenn eine Produktionsumgebung sie zeigt (9).

### 4.2 Sicherheit und Mandantentrennung

- Kein Aufruf darf Daten eines Space liefern, in dem der Aufrufer nicht Mitglied ist. Das wird doppelt erzwungen: in der Anwendung und durch Row-Level Security in der Datenbank.
- Für jeden Endpunkt gibt es automatisierte Tests, die den Zugriff über Mandantengrenzen hinweg versuchen.
- Keine Tokens im Browser; Session-Cookie mit `HttpOnly`, `Secure`, `SameSite`, gebunden an genau einen Hostnamen.
- Markdown wird ohne HTML gerendert; strikte Content Security Policy mit Nonce je Dokument.
- Objektspeicher ist nie öffentlich; Zugriff nur über kurzlebige signierte URLs nach Rechteprüfung. Hochgeladene Dateien werden von einem anderen Hostnamen als die Anwendung ausgeliefert und außer bei unbedenklichen Bildformaten immer als Download, damit eine hochgeladene HTML- oder SVG-Datei nie im Kontext der Anwendung läuft. Ausnahme sind Avatar und Icon eines Space: Sie stehen nicht im Objektspeicher, sondern sind Bilder, die der Server selbst neu geschrieben hat, und kommen nur als PNG oder JPEG von der Anwendung (5.10).
- Rate Limits je Account und Mitglied für Senden, Einladen, Suchen, Commands, Uploads und das Anlegen von Spaces, vor der Anmeldung je IP-Adresse (5.7).
- TLS für jede Verbindung von außen; im Cluster NetworkPolicies und Pod Security Standard „restricted“.
- Der Datenbanknutzer der Anwendung darf Row-Level Security nicht umgehen. Migrationen laufen unter einem eigenen Nutzer, Keycloak hat eine eigene Datenbank.

### 4.3 Datenschutz

- Hosting in der EU.
- Auskunft und Export je Account und je Space (3.1, 3.15); Löschung von Account und Space mit Fristen (siehe 3.1, 3.2).
- Logs und Traces enthalten keine Nachrichteninhalte, Zugangsdaten oder personenbezogenen Daten.
- Verschlüsselung der Daten im Ruhezustand auf Ebene von Datenbank-Volumes und Objektspeicher; Sicherungen sind verschlüsselt.
- Für den Verkauf nötig, aber außerhalb dieses Dokuments: Auftragsverarbeitungsvertrag, Verzeichnis der Unterauftragnehmer, technische und organisatorische Maßnahmen.

### 4.4 Betrieb

- Der Observability-Stack (Prometheus, Grafana, Loki, Tempo) ist im Zielcluster vorhanden und nicht Teil dieses Projekts. Nacho liefert nur, was er einsammelt: Metriken unter `/metrics` mit PodMonitor, Alarmregeln und Dashboards im Chart, Traces per OpenTelemetry, Logs auf stdout.
- Health- und Readiness-Endpunkte; geordnetes Herunterfahren aller Rollen.
- Fällt NATS aus, bleiben Senden und Lesen möglich; die Live-Zustellung setzt aus, und Clients laden nach, sobald sie wieder verbunden sind.
- Sicherung und geprobte Wiederherstellung aller dauerhaften Daten (7.4).
- Schema- und Formatänderungen nach Expand/Contract, damit alte und neue Pods während eines Rollouts nebeneinander laufen.

**Alarme und Dashboard** (Vorschlag, M5; `observability` in `.infra/values.yaml`, Regeln in `.infra/files/prometheus-rules.yaml`). Der Chart bringt PodMonitor für die drei Rollen, Keycloak und PostgreSQL, die Alarmregeln als PrometheusRule und ein Dashboard als ConfigMap für den Sidecar von Grafana. Jeder Teil hat seinen Schalter; lokal sind alle aus, denn dort läuft kein Observability-Stack. Die Regeln brauchen außerdem kube-state-metrics, rechnen je Namespace und setzen nur `severity`: `critical` weckt jemanden, `warning` gehört in den nächsten Arbeitstag, `info` nur aufs Dashboard. Wohin ein Alarm geht, entscheidet der Betrieb im Alertmanager.

| Alarm | Wann | Stufe |
|---|---|---|
| Deployment ohne bereiten Pod | `api`, `realtime`, `worker`, Keycloak oder `clamd`, fünf Minuten lang | critical |
| Objektspeicher fällt aus | höchstens die Hälfte der Pods des Speichers für Dateien oder für Sicherungen ist fünf Minuten lang bereit; ein Verbund nimmt dann nichts mehr an | critical |
| Objektspeicher geschwächt | einem Verbund fehlt eine Viertelstunde lang ein Pod; er arbeitet weiter, übersteht aber keinen weiteren Ausfall | warning |
| Metriken fehlen | Prometheus erreicht einen Pod zehn Minuten lang nicht | warning |
| Fehler des Servers | mehr als 5 % der Anfragen an `api` enden zehn Minuten lang mit 5xx; erst ab einer Anfrage alle zehn Sekunden | critical |
| Langsame API | p95 über einer Sekunde, eine Viertelstunde lang; die Exporte zählen nicht, sie dauern so lange, wie sie groß sind | warning |
| Gebremste Aktionen | mehr als eine je Sekunde in einer Klasse, eine Viertelstunde lang (5.7) | info |
| Ohne NATS | ein Pod ist fünf Minuten ohne Verbindung | warning |
| Events verloren | zehn Minuten lang erreichen Events NATS nicht (5.8) | warning |
| Langsame Browser, Anwesenheit | mehr als 50 getrennte Verbindungen in einer Viertelstunde; der Speicher der Anwesenheit scheitert eine Viertelstunde lang (5.8) | info |
| `realtime` voll | zehn Minuten lang weisen Pods Verbindungen ab, weil sie `realtime.maxConnections` halten (5.8) | warning |
| Rückstand | eine Warteschlange ist eine halbe Stunde lang bei keiner Auswertung leer (5.9) | warning |
| Rückstand ungezählt | `worker` läuft, `nacho_jobs_waiting` fehlt zehn Minuten lang; ohne die Zahl skaliert `worker` nicht (7.1) | warning |
| Aufgegebene Jobs | die Warteschlange hat in den letzten 24 Stunden einen Job nach dem letzten Versuch aufgegeben (5.9) | warning |
| Virenscan | eine Viertelstunde lang endet jeder Scan ohne Ergebnis (5.10) | warning |
| Sicherung gescheitert | der letzte Lauf des Abgleichs der Dateien, der Kopie nach außen oder der Probe ist gescheitert, bis zum nächsten gelungenen; nach der letzten gelungenen Vollsicherung der Datenbank ist eine gescheitert (7.4) | warning |
| Sicherung überfällig | die Datenbank seit mehr als 26 Stunden nicht gesichert; die Dateien oder die Kopie nach außen länger nicht, als ihr Zeitplan und zwei Stunden zulassen, mit der Vorgabe 26 und drei Stunden (7.4) | critical |
| Probe überfällig | keine gelungene Probe der Wiederherstellung, solange ihr Zeitplan und ein Tag zulassen, mit der Vorgabe acht Tage (7.4) | warning |
| WAL | eine Instanz von PostgreSQL scheitert eine Viertelstunde lang am Archivieren (7.4) | critical |
| Anmeldungen | mehr als 30 gescheiterte je Minute, eine Viertelstunde lang (5.3) | warning |

- Jede Regel hat Fälle in `.infra/files/prometheus-rules.test.yaml`, auch die, in denen sie schweigen muss. `task chart:rules` prüft die Regeln mit `promtool`, spielt die Fälle durch und prüft die Ausdrücke des Dashboards; es ist Teil von `task check` und braucht Docker.
- Die Fristen der CronJobs folgen ihrem Zeitplan: kube-state-metrics nennt den letzten und den nächsten geplanten Lauf, ihr Abstand ist das Intervall (Vorschlag, M5). Nennt es keinen, weil der CronJob angehalten ist oder noch nie geplant lief, gelten 26 Stunden und für die Probe acht Tage: Ein vergessenes Anhalten schweigt nicht. Ein ScheduledBackup nennt seinen Zeitplan nicht; deshalb nimmt der Chart für die Vollsicherung der Datenbank nur Zeitpläne an, die mindestens täglich laufen. Das Dashboard färbt das Alter der Sicherungen nach den Fristen der Vorgabe.
- Keycloak zählt Ereignisse als `keycloak_user_events_total` je Realm, Art und Fehler, ohne Person; daran hängt der Alarm für Anmeldungen (5.3).
- Das Dashboard zeigt je Namespace Pods, Anfragen, Fehler und Dauer der API, Verbindungen und Störungen von `realtime` samt abgewiesenen Verbindungen, Rückstand, aufgegebene Jobs und Virenscan, Anmeldungen und gebremste Aktionen und das Alter der Sicherungen.

**Traces** (Vorschlag, M5; `observability.traces`, `apps/server/internal/tracing`). Die drei Rollen schicken ihre Spans per OTLP über HTTP an einen Empfänger des Stacks, etwa Tempo oder einen OpenTelemetry Collector. Ohne Empfänger zeichnen sie nichts auf; lokal ist keiner eingetragen.

- Eine Spur beginnt mit einer Anfrage an `api` oder `realtime` (bei einer WebSocket-Verbindung endet sie mit dem Upgrade) oder mit einem Job. Was ein Browser oder der Ingress als `traceparent` mitschickt, zählt nicht: Sonst entschiede jeder Client, was aufgezeichnet wird.
- Darunter bekommt jede Abfrage der Datenbank einen Span, benannt nach der Abfrage, wie sqlc sie nennt. Abfragen außerhalb einer Spur, etwa der Warteschlange, bekommen keinen.
- Ein Job setzt die Spur der Anfrage fort, die ihn eingetragen hat: Die Metadaten des Jobs tragen ihren `traceparent`. Jeder Versuch ist ein eigener Span; ein periodischer Job beginnt eine eigene Spur.
- Spans tragen Methode und Route, Status, `requestId`, Name der Abfrage und SQLSTATE, Art, Warteschlange und Versuch eines Jobs. Pfad, Query, SQL mit Parametern und Fehlertexte bleiben draußen: Sie können Kennungen, Einmal-Codes und Werte einer Zeile enthalten (4.3).
- Aufgezeichnet wird ein Anteil der Spuren (`sampleRatio`, Vorgabe 10 %); ein Job folgt der Entscheidung seiner Anfrage. Jede Logzeile innerhalb einer aufgezeichneten Spur nennt deren `traceId`.
- Ohne Span bleiben Events über NATS, Nachrichten über die WebSocket-Verbindung und Aufrufe nach außen (Keycloak, Objektspeicher, Push-Dienste, SMTP).

## 5. Architektur

### 5.1 Überblick

```mermaid
flowchart LR
  B[Browser<br/>React-SPA] -->|HTTPS| IN[Ingress]
  IN -->|app: /, /api, /auth| API[api<br/>REST, Login, index.html]
  IN -->|app: /ws| RT[realtime<br/>WebSocket]
  IN -->|auth| KC[Keycloak]
  API --> PG[(PostgreSQL<br/>Datenbanken nacho, keycloak)]
  API -->|Events| NA[[NATS]]
  NA --> RT
  RT --> PG
  W[worker] -->|Jobs| PG
  W --> S3[(Objektspeicher)]
  W --> AV[ClamAV]
  W --> OUT[SMTP, Web Push]
  API -->|OIDC| KC
  W -->|Abmelden| KC
  KC --> PG
  PG -.->|WAL, Vollsicherung| BK[(Backup-Objektspeicher)]
  S3 -.->|Abgleich| BK
  B -.->|signierte URLs| S3
```

### 5.2 Komponenten

Ein Go-Programm (`nacho`), ein Container-Image, drei Rollen, die als eigene Deployments laufen und unabhängig skalieren:

| Rolle | Aufgabe | Skaliert nach |
|---|---|---|
| `api` | REST-API, Login-Fluss, Rechteprüfung, alle Schreibvorgänge, Avatar und Icon eines Space als Bild, Auslieferung des Web-Clients | CPU, Anfragen pro Sekunde |
| `realtime` | Hält WebSocket-Verbindungen, verteilt Events an Clients, verwaltet Presence und Tipp-Anzeige | Anzahl offener Verbindungen |
| `worker` | Benachrichtigungen, E-Mails, Vorschaubilder, Dateiprüfung, Abmelden bei Keycloak, Aufräumarbeiten | Rückstand der Job-Warteschlange |

Keine Rolle hält Zustand, der einen Pod-Neustart überleben muss. Microservices mit eigenen Datenbanken sind bewusst nicht vorgesehen: Sie würden Mandantentrennung, Transaktionen und lokale Entwicklung erschweren, ohne dass bei dieser Größe ein Team- oder Lastproblem dadurch gelöst würde.

### 5.3 Identität und Anmeldung

**Ein Realm für alle.** Ein Keycloak-Realm bedient alle Accounts. Keycloak beantwortet nur die Frage, wer jemand ist. Spaces, Mitgliedschaften und Rollen stehen nicht im Token, damit Einladungen, Rollenwechsel und Entfernungen sofort wirken.

**Wer hält was.** Jedes Attribut hat genau einen Besitzer:

| System | Hält |
|---|---|
| Keycloak | E-Mail-Adresse, Passwort, zweite Faktoren, Verknüpfungen zu Google und Microsoft, Sitzungen |
| Anwendung | Alles andere: Name, Avatar, Sprache, Einstellungen, Mitgliedschaften. Je Account die Keycloak-ID und eine Kopie der E-Mail-Adresse |

- Keycloak fragt bei der Registrierung nur die E-Mail-Adresse ab. Das Passwort setzt die Person, nachdem sie die Adresse über den Link in der E-Mail bestätigt hat. So verhält sich Keycloak ab 26.8, sobald die Bestätigung Pflicht ist: Niemand kann für eine fremde Adresse ein Passwort hinterlegen. Den Namen erfragt die Anwendung beim ersten Login; bei Google und Microsoft ist er vorbelegt.
- Der Account in der Anwendung entsteht beim ersten Login aus den Angaben des ID-Tokens.
- Die Kopie der E-Mail-Adresse gleicht `api` bei jeder Token-Erneuerung ab: wenige Minuten nach einer Änderung, solange die Person die Anwendung nutzt, sonst mit ihrer nächsten Anfrage. Gebraucht wird sie für Einladungen und Benachrichtigungen; wer seine Adresse bei Keycloak ändert und Nacho danach nicht öffnet, bekommt beides bis dahin an die alte. Der Abgleich ohne Zutun der Person kommt mit Export und Löschung (M5): Er braucht die Admin-API von Keycloak, die auch das Löschen eines Accounts braucht. Bis dahin geht auch die E-Mail über Ungelesenes (3.14) an die Adresse, die die Anwendung zuletzt gesehen hat (Vorschlag, M4).
- Seit M5 fragt `worker` vor jeder E-Mail an einen Account (Hinweis an Owner, E-Mail über Ungelesenes) über die Admin-API, welche Adresse Keycloak für die Person hält, und schreibt an diese; weicht sie von der Kopie ab, folgt die Kopie. Kennt Keycloak die Person nicht mehr oder ihre Adresse nur unbestätigt, geht keine E-Mail hinaus, auch nicht an die alte Adresse; ein Account, der gelöscht wird, bekommt ebenfalls keine. Antwortet Keycloak nicht, scheitert der Job und versucht es später, wie bei einem Mailserver, der nicht antwortet. Einladungen gehen an die eingetippte Adresse und fragen Keycloak nicht (Vorschlag, M5).
- E-Mail-Adresse, Passwort und zweite Faktoren ändert die Person auf Keycloaks Seiten, verlinkt aus den Einstellungen.
- Account löschen ist ein wiederholbarer Job: erst den Nutzer in Keycloak über dessen Admin-API entfernen, dann den Account in der Anwendung anonymisieren. Bricht er ab, läuft er erneut.
- Im Einzelnen (Vorschlag, M5): `api` sperrt den Account, prüft die Adresse und dann, unter der Sperre jedes Space, in dem die Person Owner ist (in der Reihenfolge ihrer IDs), dass dort ein weiterer aktiver Owner bleibt. Zwei Owner, die zugleich ihre Accounts löschen, können so nicht beide gehen. In derselben Transaktion bekommt der Account `deleted_at`, seine Sessions enden (mit dem Event an ihre Tabs, 5.8), und `account_delete` steht in der Warteschlange. Ein markierter Account meldet sich nicht mehr an (`/login-failed?reason=deleted`), zählt bei der Frage nach dem letzten Owner nicht mehr mit und bekommt keine Hinweise an Owner.
- `account_delete` löscht zuerst den Nutzer bei Keycloak, mit Passwort, zweiten Faktoren und Sitzungen; so lange könnte die Person sich dort noch anmelden, wenn auch nicht in Nacho. Dann nimmt der Job die Mitgliedschaften einzeln heraus, je Space in einer kurzen Transaktion unter der Sperre des Space, und löscht zuletzt die Zeile des Accounts. Das Löschen der Zeile übernimmt eine Funktion mit den Rechten ihres Eigentümers, die nur einen markierten Account ohne Mitgliedschaften löscht. Kennt Keycloak die Person schon nicht mehr, ist das kein Fehler; gibt es inzwischen wieder eine Mitgliedschaft, läuft der Job noch einmal.
- Die Admin-API erreicht nur `worker`, im Cluster über den Service von Keycloak (`http://nacho-keycloak:8080`): Der Ingress führt nicht zu ihr. Dafür gibt es im Realm einen eigenen vertraulichen Client (`nacho-worker`) nur mit Client Credentials. Sein Service-Account hat aus `realm-management` die Rollen `view-users` und `manage-users`, dieselben als Scope am Client, und sonst nichts; eine engere Rolle kennt Keycloak nicht. Seit Keycloak 26.8.2 nimmt die Admin-API nur Tokens an, die die Scope `kc-admin-api` tragen und damit ihre Adresse als Audience; sie ist Standard-Scope des Clients. Das Token behält `worker` bis kurz vor seinem Ablauf und holt nach einer `401` einmal ein neues. Sein Secret steht im App-Secret und erreicht nur `worker` und keycloak-config-cli.
- Was danach noch von der Person bleibt: die Ereignisse in Keycloak (wer sich wann angemeldet hat) und die Sicherungen, beide 30 Tage (7.4), und 90 Tage die ID des Accounts als Markierung der Löschung im Objektspeicher, ohne Namen und Adresse (7.4). Nachrichten, Dateien und das Audit-Protokoll bleiben beim Space, ohne Bezug zur Person.

Ein User-Storage-SPI auf die Anwendungsdatenbank, wie in Storelogix, ist verworfen: Ohne Altbestand an Nutzern brächte es nur zusätzlichen sicherheitskritischen Java-Code für Registrierung und Passwortwechsel, und Keycloak bräuchte für zweite Faktoren und Sitzungen trotzdem seine eigene Datenbank.

**Google und Microsoft.** Beide sind als Identity Provider im Realm beschrieben und abgeschaltet, bis im Chart Client-ID und Secret eingetragen sind (`keycloak.identityProviders`, 7.1). Meldet sich jemand darüber an und es gibt bereits einen Account mit derselben E-Mail-Adresse, verknüpft Keycloak beide erst, nachdem die Person einen Link an diese Adresse geöffnet oder sich mit dem bisherigen Login angemeldet hat. Keycloak speichert die Tokens der Anbieter nicht und übernimmt Name und Adresse nur beim ersten Login.

Der E-Mail-Angabe eines externen Anbieters wird nicht ungeprüft vertraut (Vorschlag):

| Anbieter | Adresse gilt als bestätigt | Begründung |
|---|---|---|
| Google | ja | Google meldet eine Adresse erst als bestätigt, wenn es sie selbst geprüft hat |
| Microsoft | nein; Keycloak verschickt beim ersten Login den Bestätigungslink | Keycloak nimmt das Feld `mail` des Kontos, ersatzweise dessen Anmeldenamen. Beides trägt der Administrator eines Mandanten in Entra ID ein, auch mit fremden Adressen, und niemand prüft es. Wer der Angabe traut, lässt ihn fremde Accounts übernehmen |

Ohne Zugangsdaten bei beiden Anbietern lässt sich die Anmeldung über Google und Microsoft selbst nicht prüfen. Geprüft ist, was lokal geht:

- Mit Platzhaltern: Der Realm lässt sich mit beiden Anbietern einspielen, die Login-Seite bietet sie an und leitet mit Client-ID, Mandant und Rücksprungadresse zu ihnen weiter, und ein abgeschalteter Anbieter verschwindet wieder.
- Mit einem Stellvertreter: Ein zweiter Realm desselben Keycloak steht als OpenID-Connect-Anbieter vor dem Realm von Nacho, einmal mit Vertrauen in die Adresse (wie Google) und einmal ohne (wie Microsoft). Das prüft den Weg durch Keycloak und die Anwendung, nicht die Eigenheiten der beiden Anbieter. Ein Browser-Test (`tests/e2e/broker.spec.ts`) richtet sich den Stellvertreter über die Admin-API von Keycloak selbst ein, wiederholt die vier Fälle bei jedem Lauf (den vierten mit beiden Stufen) und räumt ihn wieder ab; was ein abgebrochener Lauf stehen lässt, entfernt ein späterer, bevor er beginnt, sobald es älter als eine Stunde ist. Den Zugang zur Admin-API reicht `task test:e2e` aus dem Cluster durch und bricht ab, wenn er fehlt.

| Fall | Ergebnis mit dem Stellvertreter |
|---|---|
| Neue Adresse, Anbieter vertraut | Die Person landet ohne weiteren Schritt in der Anwendung. Der Name des Anbieters ist vorbelegt; dass die Session den Anbieter trägt, ist von Hand geprüft, nicht im Browser-Test |
| Neue Adresse, Anbieter nicht vertraut | Keycloak verschickt den Bestätigungslink; erst danach geht es in die Anwendung |
| Anbieter vertraut, meldet die Adresse aber als unbestätigt | Keycloak lässt sie trotzdem bestätigen |
| Zur Adresse gibt es schon einen Account (beide Stufen) | Keycloak fragt nach und verknüpft erst, nachdem die Person den Link an diese Adresse geöffnet hat. Der Name des bestehenden Accounts bleibt |

Was nur mit echten Zugangsdaten zu klären ist, steht in 10.

**Captcha.** Keycloak bringt nur reCAPTCHA von Google mit. Nacho nutzt stattdessen eine in der EU betriebene oder selbst gehostete Alternative, eingebunden als fremde Erweiterung im Keycloak-Image: auf eine Version festgeschrieben und vor der Übernahme geprüft. Das Verbot eigener Erweiterungen gilt nur dem User-Storage-SPI.

Gewählt ist ALTCHA (Vorschlag, in M1 so umgesetzt). Der Browser löst eine Rechenaufgabe, die Keycloak selbst stellt und selbst prüft: kein Aufruf bei einem Dritten, kein Cookie, kein Konto bei einem Anbieter und kein Dienst, der ausfallen kann. Die Aufgabe kostet einen Browser rund eine halbe Sekunde und läuft, während die Person das Formular ausfüllt. Erwogen und nicht gewählt: Friendly Captcha (aus Deutschland, aber ein Dienst des Anbieters, den jede Registrierung aufruft, und kostenpflichtig), hCaptcha und Cloudflare Turnstile (keine Anbieter aus der EU).

| Baustein | Version, Lizenz | Quelle | SHA-256 |
|---|---|---|---|
| Erweiterung `keycloak-altcha` | 2.0.0, MIT | Release-JAR von `git.lacontrevoie.fr/lacontrevoie/keycloak-altcha` | `78ccf6b9927b8100c5dcd1f1defd35eb86adf59a518652db5e11ca30fc70d559` |
| Widget `altcha` | 3.0.11, MIT | npm, `dist/main/altcha.min.js` | `8c9f48071aed102577302e6c079bbdd59567a03175603e877ff5a53091b0c761` |

Beide Dateien liegen mit ihren Lizenzen im Repository (`apps/keycloak/vendor/`): Der Build des Images hängt an keinem fremden Server, und im Review steht, was ins Image kommt. Version und Prüfsumme stehen im Dockerfile; der Build prüft sie und bricht ab, wenn eine Datei nicht die veröffentlichte ist.

Geprüft vor der Übernahme: Die Erweiterung besteht aus einer einzigen eigenen Klasse, einem Schritt im Registrierungs-Flow. Ihr Quelltext ist gelesen (Commit `5735b02`), und ihr Bytecode im JAR enthält keine Zugriffe auf Netz, Dateien, Prozesse oder Reflection. Der Rest des JAR sind die Bibliotheken `org.altcha:altcha` 2.0.1 und `org.json:json`, Klasse für Klasse gleich mit den Fassungen auf Maven Central. Gebaut ist sie gegen Keycloak 26.6; unter 26.8 startet sie, und die Registrierung läuft im Browser-Test durch. Bei jedem Update von Keycloak oder der Erweiterung wiederholt sich diese Prüfung.

Bekannte Schwächen, in Kauf genommen:

- Eine Rechenaufgabe bremst Skripte, sie hält niemanden auf, der Rechenzeit bezahlt. Zusammen mit der Bestätigung der Adresse und dem Rate Limit je IP-Adresse (5.7) reicht das gegen Massenregistrierung.
- Welche Lösungen schon eingereicht wurden, merkt sich jeder Keycloak-Pod für sich im Arbeitsspeicher. Eine Lösung lässt sich deshalb je Pod einmal und nach dessen Neustart erneut einreichen, bis sie abläuft. Aufgaben gelten darum nur 15 Minuten.
- Diese Liste leert sich nur mit dem Neustart des Pods. Sie wächst um wenige hundert Byte je Registrierung; bei der erwarteten Menge und einem Neustart mit jedem Release ist das unkritisch. Sollte es anders kommen, ist das ein Fehlerbericht an die Erweiterung, kein eigener Java-Code.
- Die Erweiterung liest ihre Einstellungen ungeprüft; fehlt eine, scheitert jede Registrierung. Der Chart setzt deshalb alle, und der Browser-Test der Registrierung läuft in CI.
- Die Erweiterung pflegt ein kleines Projekt, und sie greift auf interne Klassen von Keycloak zu. Ein Update von Keycloak kann sie brechen, bevor es eine passende Fassung gibt. Der Ausweg steht bereit: `keycloak.captcha.enabled=false` nimmt den Schritt aus dem Flow, und die Registrierung läuft ohne Captcha weiter, geschützt durch die Bestätigung der Adresse und das Rate Limit.
- Widget und Erweiterung müssen zueinander passen: Das Format von Aufgabe und Lösung ist auf beiden Seiten dasselbe. Beide Versionen werden deshalb gemeinsam angehoben.
- Der Registrierungs-Flow des Realms ist eine Kopie des eingebauten mit einem zusätzlichen Schritt. Ändert Keycloak seinen eingebauten Flow, zieht die Kopie nicht von selbst nach; sie wird bei jedem Update verglichen, wie die Vorlage `register.ftl`.

Der Schritt hängt in einem eigenen Registrierungs-Flow des Realms und lässt sich im Chart abschalten (`keycloak.captcha.enabled`). Den Schlüssel, mit dem Keycloak die Aufgaben signiert, liefert ein Secret (7.1). Das Captcha steht nur vor der Registrierung mit E-Mail-Adresse: Vor dem Login schützt die Sperre nach Fehlversuchen, und wer über Google oder Microsoft kommt, ist dort geprüft.

**Anmeldung im Web.** Die Rolle `api` ist bei Keycloak als vertraulicher Client registriert und führt den OIDC-Fluss (Authorization Code mit PKCE) selbst durch. Der Browser erhält nur ein Session-Cookie. In Storelogix übernimmt das der Next.js-Server, und der Browser bekommt das Access-Token; hier entfällt beides:

- Tokens sind für Skripte im Browser nicht erreichbar.
- Die WebSocket-Verbindung authentifiziert sich über dasselbe Cookie.
- Bilder und Dateien lassen sich über normale URLs einbinden; `<img>` kann keinen Authorization-Header senden.

Folgen: Schreibende Aufrufe brauchen einen CSRF-Schutz (Origin-Prüfung und Pflicht-Header), der WebSocket-Handshake prüft die Origin. Die Session liegt serverseitig in PostgreSQL. Meldet Keycloak eine Abmeldung oder scheitert die Token-Erneuerung, endet die Session und die WebSocket-Verbindung wird geschlossen.

Spätere native Clients melden sich als öffentliche OIDC-Clients an und senden Bearer-Tokens; die API akzeptiert dann beide Wege.

**Vorbereitung für Mandanten-SSO.** Später bekommt ein Space mit SSO eine Keycloak-Organisation mit E-Mail-Domain und eigenem Identity Provider. Damit das ohne Umbau geht, gilt ab v1:

- Die Session merkt sich, über welchen Identity Provider die Anmeldung lief. Keycloak schreibt ihn als Claim `idp` ins ID-Token; bei E-Mail und Passwort bleibt er leer.
- Der Zugriff auf einen Space läuft über eine zentrale Prüffunktion. Dort lässt sich später die Regel ergänzen „dieser Space verlangt Anmeldung über seinen IdP“, einschließlich erneuter Anmeldung beim Wechsel in einen solchen Space.
- Der Space hat ein leeres Feld für die zugehörige Organisation.

**Konfiguration als Code.** Realm, Clients, Identity Provider und Flows liegen im Repository und werden mit keycloak-config-cli eingespielt; die Login-Seiten bekommen ein eigenes Theme. Beides wie in Storelogix.

Das Theme setzt Farben, Schrift und Texte und lässt Keycloaks Vorlagen sonst unberührt, damit Updates sie mitbringen. Eine Vorlage ist kopiert: `register.ftl`, weil das Captcha einen Platz im Formular braucht. Sie wird bei jedem Update von Keycloak mit dem Original verglichen. Vergessen lässt sich das nicht: Der Build des Images prüft die Prüfsumme des JAR, aus dem die Vorlage stammt, und bricht mit einer neuen Keycloak-Version ab, bis jemand verglichen und die Prüfsumme nachgezogen hat (`apps/keycloak/vendor/README.md`). Die Texte der Seiten und der E-Mails, die Keycloak verschickt, gibt es in Deutsch und Englisch; Deutsch duzt, wie die Anwendung.

**Einstellungen des Realms** (Vorschlag, in M0 so umgesetzt; alle stehen in `.infra/templates/keycloak-realm.yaml`):

| Einstellung | Wert |
|---|---|
| Passwort | Mindestens 10 Zeichen, nicht die E-Mail-Adresse |
| Fehlversuche | Nach 10 in Folge eine Minute Sperre, dann steigend bis höchstens 15 Minuten |
| Links in E-Mails (Adresse bestätigen, Passwort zurücksetzen) | 30 Minuten gültig. Eine begonnene Anmeldung bleibt in `api` eine Stunde offen, damit eine Registrierung samt E-Mail und Passwort hineinpasst |
| Ereignisse | Keycloak hält 30 Tage fest, wer sich wann von welcher IP-Adresse angemeldet hat und was über die Admin-Konsole geändert wurde. Beides gehört zu Auskunft und Löschung (4.3). Ins Log der Pods kommen sie nicht (Vorschlag, M5): Der Realm hat keinen Listener. Gezählt werden sie als Metrik je Realm, Art und Fehler, ohne Person (4.4) |
| Tokens | Enthalten nur, wer jemand ist; Rollen des Realms stehen in keinem Token |
| Sitzung | Endet nach 30 Tagen ohne Aktivität, spätestens nach 90 Tagen. Solange gilt auch die Session in Nacho |
| Access-Token | 5 Minuten; bei der Erneuerung gleicht `api` die E-Mail-Adresse ab |
| Refresh-Token | Mehrfach verwendbar: Mehrere Pods von `api` erneuern dieselbe Session |
| Anmelden mit Passwort am Token-Endpunkt | Kein Client des Realms darf es, auch nicht `admin-cli`, den Keycloak in jedem Realm anlegt. Passwörter gehen nur über die Anmeldeseite, hinter Captcha und Grenze je IP-Adresse (Vorschlag, M5) |

**Session in der Anwendung.** Das Cookie trägt ein Zufallstoken; in PostgreSQL steht davon nur der Hash, das Refresh-Token liegt verschlüsselt daneben. Die Schlüssel dafür lassen sich im laufenden Betrieb tauschen, in drei Releases, weil während eines Rollouts Pods zweier Releases nebeneinander laufen: Der neue Schlüssel kommt erst ans Ende der Liste, damit jeder Pod ihn lesen kann, rückt dann nach vorn und verschlüsselt, und zuletzt entfällt der alte. Der letzte Schritt wartet so lange, wie eine Sitzung ohne Aktivität lebt (30 Tage): Ein Refresh-Token wird erst bei seiner nächsten Erneuerung neu verschlüsselt. Wer den alten Schlüssel früher entfernt, meldet alle ab, deren Token noch mit ihm verschlüsselt ist, und ihre Sitzung bei Keycloak läuft erst dort aus.

**Abmelden.** `api` löscht die Session und trägt in derselben Transaktion einen Job ein, der sie über den Rückkanal bei Keycloak beendet. `worker` führt ihn sofort aus und wiederholt ihn, bis Keycloak geantwortet hat. In Nacho ist die Person damit sofort abgemeldet, auch wenn Keycloak gerade nicht antwortet, und die Sitzung dort bleibt trotzdem nicht stehen.

**Abmeldung durch Keycloak.** Beendet Keycloak eine Sitzung von sich aus, weil ein Admin jemanden abmeldet oder die Person es in Keycloaks Kontoverwaltung tut, ruft es `api` über den Rückkanal auf (OpenID Connect Back-Channel Logout). `api` prüft Signatur, Aussteller, Empfänger, Ablauf und Art des Tokens und beendet die Sessions, die zu dieser Sitzung bei Keycloak gehören; nennt das Token keine Sitzung, alle des Accounts. Die offenen WebSocket-Verbindungen schließen sich wie bei einer Abmeldung in Nacho. Die Route liegt auf dem internen Port von `api`, den nur der Cluster erreicht, nicht auf dem öffentlichen; geschützt ist sie durch die Signatur des Tokens. Kommt der Aufruf nicht an, endet die Session trotzdem: mit der nächsten Token-Erneuerung, also nach höchstens fünf Minuten Nutzung.

**Keycloak nicht erreichbar.** Kann `api` ein Token nicht erneuern, bleibt die Session gültig und der nächste Versuch folgt kurz darauf: Ein Ausfall von Keycloak meldet niemanden ab. Neue Anmeldungen gehen in dieser Zeit nicht.

**Alternativen zu Keycloak**, geprüft und nicht gewählt:

| Produkt | Einordnung |
|---|---|
| Zitadel | In Go geschrieben, leichter zu betreiben, Organisationen mit eigenem IdP sind Kernfunktion. Lizenz laut aktuellen Quellen AGPL-3.0. Wäre die Wahl, wenn Keycloak neu zu lernen wäre. |
| Ory Kratos und Hydra | Bausteine ohne Oberfläche; Organisationen und SSO je Mandant nur mit Enterprise-Lizenz. |
| Login selbst gebaut | Ein Speicher und kein zusätzliches System, aber die gesamte Verantwortung für Kontosicherheit läge bei uns. |

Für Keycloak sprechen Realm als Code, Theme, Betrieb im Cluster und Rollout ohne Abmeldung, die aus Storelogix vorhanden sind.

### 5.4 Autorisierung

Alle Rechteprüfungen laufen durch eine Schicht in der Anwendung: Darf dieses Mitglied diese Aktion an diesem Objekt ausführen? Eingaben sind die Rolle im Space, die Mitgliedschaft in der Konversation und die Einstellungen des Space. Keycloak Authorization Services werden nicht verwendet. Plattform-Admins erkennt die Anwendung an einer Realm-Rolle.

Wer kein aktives Mitglied eines Space ist, bekommt für alles darin `404 not_found`: dieselbe Antwort wie für einen Space, den es nicht gibt. Das gilt für alle, die nie Mitglied waren, entfernt oder deaktiviert sind oder nur eine Einladung haben; die API verrät so nicht, welche Spaces es gibt. Fehlt einem Mitglied das Recht, ist die Antwort `403 forbidden`. Ein Test geht dafür alle Operationen der API-Beschreibung durch, deren Pfad einen Space nennt, und vergleicht Antwort und Datenbank; eine neue Route ist damit abgedeckt, sobald sie beschrieben ist.

### 5.5 Mandantentrennung in der Datenbank

- Jede mandantenbezogene Tabelle hat eine Spalte `space_id`, die Teil der Schlüssel ist. Fremdschlüssel schließen `space_id` ein, sodass ein Datensatz nicht auf Daten eines anderen Space zeigen kann.
- Jede Transaktion setzt zu Beginn den aktuellen Space und Account. Row-Level-Security-Regeln vergleichen dagegen. Vergisst eine Abfrage den Filter, liefert sie nichts statt fremder Daten.
- Das Setzen geschieht je Transaktion und verträgt sich daher mit Connection-Pooling.
- Mit `space_id` in allen Schlüsseln bleibt der Weg offen, große Tabellen später zu partitionieren oder einzelne Mandanten auf eine eigene Datenbank zu legen.

So ist es umgesetzt (M1):

- Genau ein Paket im Server öffnet Transaktionen auf Mandantendaten. Es prüft die Mitgliedschaft, setzt `nacho.space_id` und `nacho.account_id` für die Dauer der Transaktion und reicht die Rolle des Mitglieds an die Rechteprüfung weiter. Die Regeln lesen die Werte über die Funktionen `nacho_space()` und `nacho_account()`; ohne Wert zeigt eine Tabelle nichts.
- Über den Space der Transaktion hinaus sieht ein Account nur Eigenes: seine Mitgliedschaften und deren Spaces für den Space-Switcher, Einladungen an seine Adresse und die Einladung, deren Token er vorlegt, mit ihrem Space, solange sie offen ist.
- Drei Aufgaben reichen über alle Spaces und sind Funktionen, die mit den Rechten ihres Eigentümers laufen: wie viele Spaces der Account der Transaktion am Tag angelegt hat (auch gelöschte und verlassene), welche gelöschten Spaces fällig sind, und das Entfernen alter Einladungen. Sie geben nur Zahlen und IDs heraus, und nach einem fremden Account lässt sich über sie nicht fragen. In wie vielen Spaces ein Account Mitglied ist, zählt er aus den Zeilen, die er ohnehin sieht.
- Jobs handeln ohne Mitglied, aber nie ohne Space: Sie binden ihre Transaktion an den Space, für den sie eingetragen wurden.
- Die Wege zu Mandantendaten ohne Prüfung der Mitgliedschaft (Eintritt über eine Einladung, Jobs, die Fragen über alle Spaces) sind Funktionen desselben Pakets. Ein Test hält die Liste ihrer Aufrufer fest; ein neuer Aufrufer fällt damit im Review auf.
- Alles, was Mitglieder, Rollen und Einladungen eines Space ändert oder den Space löscht, sperrt zuerst die Zeile des Space und läuft damit hintereinander. Erst mit der Sperre liest die Transaktion Space und Rolle der handelnden Person neu und prüft dann das Recht: Wer in der Wartezeit Rolle oder Mitgliedschaft verloren hat, handelt mit dem, was übrig ist. Die Reihenfolge der Sperren ist überall dieselbe, Account, dann Space, dann Mitglied oder Einladung, sodass zwei Änderungen nie aufeinander warten. Die Sperre hält niemanden auf, der im Space nur etwas anlegt (Nachrichten, später). Einzige Ausnahme ist der Job, der alte Einladungen entfernt: Er läuft über alle Spaces, sperrt keinen und übergeht stattdessen jede Einladung, die gerade jemand ändert, etwa weil dieselbe Adresse erneut eingeladen wird.
- Die Regeln der Datenbank sind die zweite Linie, nicht die Fachlogik: Ob eine Einladung noch gilt, entscheidet die Anwendung, und die Regel dazu ist bewusst gröber. Endgültig löschen lässt die Datenbank einen Space nur, wenn seine Frist abgelaufen ist.
- Der Login der Anwendung besitzt keine Tabelle und kann die Regeln nicht umgehen; sonst startet keine Rolle (7.4).

Dazu mit M2:

- Konversationen, ihre Mitglieder und Nachrichten sehen die Regeln der Datenbank nur im Space der Transaktion. Ob ein Mitglied eine Konversation lesen darf, prüft die Anwendung: Das hängt an Art und Mitgliedschaft der Konversation und wäre als Regel in jeder Abfrage teuer.
- Über Spaces hinweg zeigt eine Sicht dem Account der Transaktion, welchen Konversationen er angehört und wie viel dort ungelesen ist, als IDs und Zahlen. Daraus entstehen die Zähler im Space-Switcher und die Liste dessen, was eine Echtzeit-Verbindung hört (5.8). Gelöschte Spaces und beendete oder deaktivierte Mitgliedschaften zeigt sie nicht.
- Was ändert, wer einer Konversation angehört oder was für ein Channel sie ist, sperrt wie jede Änderung an Mitgliedern zuerst den Space. Senden, Bearbeiten und Löschen einer Nachricht sperren nur die Konversation: Unter dieser Sperre entsteht die Sequenznummer, und ein belebter Channel hält den Rest des Space nicht auf. Die Reihenfolge ist Account, Space, Konversation, dann Mitglied, Einladung oder Nachricht.
- Die Reihenfolge gilt auch dort, wo ein Mitglied mehrere Channels zugleich betritt oder verlässt: Wer dem Space beitritt, sperrt die Standard-Channels, bevor Einladung und Mitglied gesperrt sind; wer ihn verlässt oder entfernt wird, sperrt zuerst alle seine Channels, in fester Reihenfolge. Die Sperre auf einem Mitglied lässt Zeilen zu, die auf es verweisen. Eine Nachricht, die gerade geschrieben wird, hält ihren Channel und wartet auf niemanden; ohne das warteten Senden und Entfernen aufeinander, bis die Datenbank eines von beiden abbricht. Ausnahme (M4): Die Jobs des Suchindex (5.9) sperren die Nachrichten, die sie schreiben, ohne deren Konversation, mehrere zugleich in der Reihenfolge ihrer ID. Bearbeiten und Löschen sperren je nur eine Nachricht, sodass keiner der beiden im Kreis auf den anderen wartet.
- Mitglieder und Nachrichten einer Konversation verweisen neben der Konversation auch direkt auf den Space. Beim endgültigen Entfernen eines Space löscht die Datenbank sie so in einem Schritt, statt an den Verweisen auf die Mitglieder des Space zu scheitern, die im selben Zug verschwinden.

### 5.6 Datenmodell (Kern)

| Tabelle | Inhalt |
|---|---|
| `accounts` | Globale Identität: Keycloak-ID, Kopie der E-Mail-Adresse, Name, die Kennung des Avatars, Sprache, je Weg der Benachrichtigung ein Schalter (M4), Version |
| `account_avatars` | Je Account höchstens ein Bild: Kennung, Typ und die Bytes. Die Kennung steht auch am Account und wechselt mit jedem neuen Bild (Vorschlag, M4) |
| `sessions` | Web-Sessions mit verschlüsseltem Refresh-Token, verwendetem IdP und der zugehörigen Sitzung bei Keycloak |
| `spaces` | Slug, Name, Icon als Emoji und die Kennung des Bildes, Einstellungen, Suchsprache, Plan, Kontingent für Dateien, Feld für SSO-Organisation, Version, Zeitpunkt und Frist einer Löschung |
| `space_icons` | Je Space höchstens ein Bild als Icon, wie `account_avatars` (Vorschlag, M4) |
| `memberships` | Account in Space: Rolle, Anzeigename, Status. Die ID ist die Mitglieds-ID, auf die alles andere im Space verweist |
| `invitations` | E-Mail oder Link, Token-Hash, Ablauf, Nutzungen, Widerruf |
| `conversations` | Typ (öffentlich, privat, DM, Gruppen-DM), Name, Thema, Beschreibung, Archivstatus, Standard-Channel ja/nein, Haupt-Channel ja/nein, wer sie angelegt hat, Zahl der Mitglieder, letzte Sequenznummer, bei Direktnachrichten ein Schlüssel aus den Teilnehmern, Version, Zeitpunkt der Löschung |
| `conversation_members` | Mitglied in Konversation: Lesestand; die Benachrichtigungsstufe, wenn sie von der Voreinstellung abweicht (3.14) |
| `messages` | Text, Verfasser, ID des Clients, Sequenznummer, Bearbeitungs- und Löschzeitpunkt, Art (Text oder Aktion wie `/me`), Fassung; bei einer Antwort die Ausgangsnachricht, an der Ausgangsnachricht Zahl, letzte Sequenznummer, Zeitpunkt und letzte Verfasser der Antworten; ob sie im Suchindex steht |
| `message_search` | Der Suchindex: je Nachricht, die nicht gelöscht ist, die Wortstämme ihres Textes und der Namen ihrer Dateien in der Suchsprache des Space (5.11). Er steht neben den Nachrichten statt in ihrer Zeile und lässt sich jederzeit aus ihnen neu schreiben (Vorschlag, M4) |
| `reactions` | Je Nachricht, Emoji und Mitglied eine Zeile |
| `mentions` | Abgeleitet aus dem Text: je erwähntem Mitglied eine Zeile, eine ohne Mitglied für `@channel` und `@here`; dient dem Zählen |
| `thread_subscriptions` | Wer welchem Thread folgt, mit Lesestand |
| `files` | Je Datei: Konversation, hochladendes Mitglied, Name, Größe, erkannter Typ, Schlüssel im Objektspeicher, Prüfstatus, bei Bildern Maße und Vorschaubild, die Nachricht, an der sie hängt, mit ihrer Position, Zeitpunkt der Löschung. Eine eigene Tabelle `message_attachments` gibt es nicht: Eine Datei hängt an höchstens einer Nachricht (Vorschlag, M4) |
| `notifications` | Je Mitglied und Nachricht, die es etwas angeht, eine Zeile: Konversation, Grund, bei einer Antwort der Thread, die Sequenznummer, ob eine E-Mail dafür aussteht und welcher Job sie dafür seit wann vorgemerkt hat. Abgeleitet wie `mentions`; ob sie noch gilt, sagt der Lesestand. Nach 30 Tagen entfernt (Vorschlag, M4) |
| `push_subscriptions` | Je Session die Adresse, unter der der Push-Dienst ihren Browser weckt. Sie gehört zum Account, nicht zu einem Space, und endet mit der Session. Eine Tabelle `notification_settings` gibt es nicht: Die Stufe steht an der Mitgliedschaft in der Konversation, die Schalter stehen am Account (Vorschlag, M4) |
| `audit_events` | Wer hat wann was geändert |

Die Tabellen der Job-Warteschlange (5.9) kommen dazu.

**Sortierfolgen** (Vorschlag, M5). Die Datenbank behält die Sortierfolge, mit der sie angelegt ist (bei CloudNativePG „C“). Was nach Namen ordnet (Mitglieder, Spaces, Channels, auch beim Blättern), nennt die Sortierfolge `name_order`: ICU mit den Regeln für alle Sprachen und Ziffern als Zahl, wie der Web-Client sortiert. Ein Umlaut steht bei seinem Grundbuchstaben, „kanal-2“ vor „kanal-10“. Kein Index hängt an ihr: Eine neue Version von ICU im Image verschiebt höchstens die Reihenfolge, und PostgreSQL warnt, bis der Betrieb die Version nachträgt (`docs/operations.md`). E-Mail-Adressen tragen `pg_c_utf8`: `lower()` faltet damit jeden Buchstaben, nicht nur ASCII, und die Indizes darauf hängen an keiner Bibliothek; die Mitgliedersuche faltet ebenso. Beides bieten auch die verwalteten Dienste, `pg_c_utf8` ab PostgreSQL 17.

Das Audit-Protokoll gehört zum Space und wird mit ihm endgültig gelöscht. Länger als der Space bleibt es nicht: Wer es braucht, exportiert den Space, bevor er endgültig entfernt ist, und hat es dann ganz (3.15). Ein Protokoll ohne Space hätte niemanden, der es lesen darf (Vorschlag, M5).

Jede Nachricht bekommt eine global eindeutige, zeitlich sortierbare ID (UUIDv7) und eine je Konversation lückenlose Sequenznummer. Die Sequenznummer legt die Reihenfolge fest, dient als Cursor beim Nachladen und als Lesestand, und der Client erkennt an ihr, ob ihm Nachrichten fehlen. Antworten zählen je Thread in einer eigenen Folge (3.8); eindeutig ist die Nummer deshalb je Konversation unter den Nachrichten des Verlaufs und je Thread unter dessen Antworten.

Jede Nachricht trägt außerdem eine Fassung (`revision`), die mit jeder Änderung an ihr steigt: Bearbeitung, Löschung, Reaction, neue Antwort (Vorschlag, M3). Antwort und Event derselben Änderung treffen beim Client in beliebiger Reihenfolge ein; von zwei Fassungen behält er die höhere.

Wird ein Account gelöscht, bleibt seine Mitgliedschaft als anonymisierter Eintrag ohne Bezug zum Account stehen, damit Nachrichten weiter einen Verfasser haben. Im Einzelnen (Vorschlag, M5): `memberships.account_id` ist leer, die Rolle `member`, der Status `removed`, ohne Anzeigenamen und Abwesenheit; die API nennt den Namen eines solchen Mitglieds leer, und der Client zeigt „Gelöschter Nutzer“. Einladungen vergessen den Namen, unter dem die Person eingeladen hat. Bis der Job fertig ist, trägt der Account `deleted_at`.

### 5.7 API

- REST mit JSON unter `/api/v1`. Mandantenbezogene Pfade beginnen mit `/api/v1/spaces/{spaceId}/…`; die API kennt Spaces nur über ihre ID, nie über Slug oder Hostname.
- Die OpenAPI-Beschreibung liegt im Repository und ist die Quelle: Daraus entstehen die Go-Schnittstellen des Servers und, wie in Storelogix mit `openapi-typescript`, die TypeScript-Typen des Clients. Die Typen der WebSocket-Events stehen in derselben Datei.
- Fehler haben ein einheitliches Format (`code`, `error`, `requestId`, `fields`); die möglichen Codes je Operation stehen als `x-error-codes` in der Beschreibung. Ebenfalls wie in Storelogix.
- Alle Schreibvorgänge laufen über REST, auch das Senden von Nachrichten und das Ausführen von Slash-Commands. So gibt es genau einen Weg für Validierung, Rechteprüfung, Rate Limits und Idempotenz.
- Listen blättern über Cursor, nicht über Seitenzahlen. Eine Seite hat 50 Einträge, auf Wunsch bis zu 100. Ein Cursor ist für den Client eine undurchsichtige Zeichenkette von höchstens 1000 Zeichen; einen längeren oder einen, den keine Liste ausgegeben hat, weist der Server als ungültige Anfrage ab.
- Was mehrere zugleich bearbeiten können (Profil, Space), trägt eine Version: als `ETag` im Header und als Feld im Körper. Eine Änderung nennt mit `If-Match` die Version, auf der sie beruht. Fehlt die Angabe, antwortet die API mit `428`; ist sie überholt, mit `412`, und der Client zeigt den neuen Stand, statt ihn zu überschreiben. Eine Änderung, die nichts ändert, erhöht die Version nicht und hinterlässt keinen Eintrag im Audit-Protokoll.
- Die Prüfungen laufen in fester Reihenfolge, damit eine Antwort nichts verrät, was der Aufrufer nicht wissen darf: Format der Anfrage (`400`, `428`), Mitgliedschaft (`404`), Recht (`403`), zuletzt der Vergleich der Version (`412`).
- Grenzen, die der Client kennen muss (Höchstzahlen, Fristen, Seitengrößen), stehen als `x-limits` in der Beschreibung. Ein Test hält sie mit dem Code gleich, wie die Fehlercodes.
- Exporte (`getAccountExport`, `getSpaceExport`) antworten mit einer JSON-Datei als Anhang, die nach und nach kommt (Vorschlag, M5). Rechte und den Kopf der Datei liest `api` vor dem ersten Byte, sodass eine Ablehnung ein gewöhnlicher Fehler bleibt; den Rest liest er Seite für Seite zu 500 Zeilen, jede in einer kurzen Transaktion, sodass keine offen bleibt, solange der Download dauert. Was sich währenddessen ändert, steht schon darin oder noch nicht. Jede Seite eines Space-Exports prüft erneut, ob der Owner noch Owner ist. Statt einer Minute für die ganze Antwort hat jedes Stück eine Minute, um hinauszugehen. Bricht etwas ab, nachdem der Status hinaus ist, bricht `api` die Verbindung ab, und der Client hat keine vollständige Datei. Der Web-Client hält die Datei im Speicher, bis er sie dem Browser zum Speichern gibt; die Frist dieser Aufrufe gilt bis zu den Headern, nicht für den Körper; bei allen anderen schließt sie den Körper ein.
- Der Körper einer Anfrage ist höchstens 64 KiB groß. Die Grenze greift vor der Prüfung der Session, damit auch Unangemeldete den Server nicht beliebig viel lesen lassen; was darüber liegt, ist `400 invalid_request`. Dateien laufen nicht über die API, sondern direkt zum Objektspeicher (5.10). Einzige Ausnahme sind die Bilder für Avatar und Icon eines Space mit höchstens 512 KiB (5.10).
- Text, der angezeigt wird (Namen), enthält keine Steuerzeichen und keine der gängigen unsichtbaren Zeichen wie den breitenlosen Leerraum, die Zeilen- und Absatztrenner von Unicode oder die Marken, die die Schreibrichtung drehen: Ein Name soll den Text um sich herum weder umbrechen noch umdrehen, und er zeigt etwas. Verbinder und Variantenselektoren bleiben erlaubt, weil Emoji und mehrere Schriften sie brauchen, die unsichtbaren Tag-Zeichen nur dort, wo sie die Region einer Flagge buchstabieren. Eindeutig macht das Namen nicht; sie sind Anzeige, kein Schlüssel. Als unsichtbar gilt auch, was Unicode Darstellern auszulassen aufgibt (`Default_Ignorable_Code_Point`, etwa die Hangul-Füllzeichen). Dieselbe Prüfung gilt dem Namen, den Google oder Microsoft bei der ersten Anmeldung mitbringen: Besteht er sie nicht oder ist er länger als erlaubt, fragt die Anwendung selbst nach dem Namen. Gekürzt wird er nicht, weil ein Schnitt mitten in ein Zeichen aus mehreren Teilen fallen kann. In E-Mail-Adressen sind auch die Verbinder und Variantenselektoren nicht erlaubt.
- Längen von Namen zählen in Zeichen (Codepoints), im Server wie im Client; die Länge einer E-Mail-Adresse zählt in Bytes.
- Das Icon eines Space ist genau ein Emoji: eine Flagge, eine Taste oder Bildzeichen, die der Verbinder zu einem Bild fügt, je mit höchstens einem Hautton und einem Variantenselektor. Ohne Tabelle aller Emoji prüft der Server den Aufbau, nicht, ob eine Schrift die Folge als ein Bild zeichnet; die Oberfläche gibt dem Icon deshalb den Platz eines Zeichens und schneidet ab, was darüber hinausgeht.
- Prüfungen im Client spiegeln die des Servers und sind nie strenger. Zeichen, die der Browser noch nicht kennt, lässt der Client durch; der Server entscheidet.
- Was eine Voraussetzung im eigenen Profil verletzt, ist `409` mit eigenem Code: `name_required`, wenn der Account noch keinen Namen hat.
- Mehrzeiliger Text (Nachricht, Beschreibung eines Channels) wird geprüft und gespeichert wie in 3.7 beschrieben.
- Ein Slash-Command, den es nicht gibt, ist `400 unknown_command` (3.10).
- Was am Zustand einer Konversation scheitert, ist ebenfalls `409` mit eigenem Code: `channel_name_taken`, `default_channel` (ein Standard-Channel wird nicht archiviert, gelöscht oder privat), `main_channel` (den Haupt-Channel verlässt niemand, und er bleibt Standard-Channel), `conversation_archived`.
- Ein Aufruf, der etwas anlegt, was es schon geben kann, antwortet beim ersten Mal mit `201` und danach mit `200` und dem Bestehenden: eine Direktnachricht eröffnen, einem Channel beitreten, eine Nachricht mit derselben ID des Clients senden. So lässt sich jeder dieser Aufrufe gefahrlos wiederholen. Ein `PUT`, das einen Zustand herstellt (einem Thread folgen, mit einem Emoji reagieren), legt nichts mit eigener Adresse an und antwortet immer mit `200` und dem Stand danach.
- Benachrichtigungen (Vorschlag, M4): `GET /api/v1/notifications` nennt über alle Spaces des Accounts, worüber er benachrichtigt wurde und was er davon nicht gelesen hat, die jüngste Benachrichtigung zuerst und nur mit Kennungen. Geordnet ist nach dem Augenblick, in dem die Benachrichtigung entstand, nicht nach der Nachricht: Zu einer älteren Nachricht kann sie später entstehen als zu einer jüngeren. Was eine Benachrichtigung zeigt, liefert `GET /api/v1/spaces/{spaceId}/notifications/{messageId}`, im Space der Nachricht und mit dessen Rechteprüfung. Die Stufe einer Konversation ist eine eigene Unterressource (`PUT …/conversations/{conversationId}/notification-level`), die Adresse für Web Push eine der Session (`PUT` und `DELETE /api/v1/session/push-subscription`). `GET /api/v1/push-configuration` nennt den öffentlichen Schlüssel des Servers oder keinen, wo die Umgebung kein Web Push anbietet. Die Schalter der drei Wege gehören zum Profil und werden mit ihm geändert. Der Zähler eines Space nennt mit `mutedCount`, wie viele Konversationen das Mitglied dort stumm gestellt hat (5.12).
- Zum Start lädt der Client mit `GET /api/v1/bootstrap` Account, Spaces, Zähler und, für den geöffneten Space, die erste Seite der Konversationen in einem Aufruf (5.12). Jeder Teil ist die Antwort der Route, die ihn auch einzeln liefert.

**Rate Limits** kommen ohne eigenen Speicher aus:

- Seltene Aktionen (Einladungen, neue Spaces, Uploads gegen das Kontingent) zählt `api` exakt in PostgreSQL, aus den Zeilen, die dabei ohnehin entstehen. Einladungen zählt sie im Audit-Protokoll, weil eine erneuerte Einladung keine neue Zeile ist. Wer die Grenze erreicht, bekommt `429 limit_reached`.
- Häufige Aktionen (Senden, Commands, Suchen) begrenzt jeder Pod mit einem Zähler im eigenen Arbeitsspeicher. Das ist bewusst ungenau: Bei n Pods ist im ungünstigsten Fall das n-Fache möglich. Als Bremse gegen Missbrauch reicht das; verlangt ein Tarif später exakte Limits, kommt ein gemeinsamer Zähler dazu.
- Unangemeldete Aufrufe (Login, Registrierung) begrenzt der Ingress je IP-Adresse.

Im Einzelnen (Vorschlag, M5):

- *Häufige Aktionen.* Jede Klasse ist ein Eimer je Account: Ein Stoß geht auf einmal durch, danach kommt je Abstand eine Aktion dazu, bis der Eimer wieder voll ist. Eine abgelehnte Aktion kostet nichts. Die Werte sind großzügig für eine Person und eng für ein Skript:

  | Klasse | Routen | Stoß | danach eine je |
  |---|---|---|---|
  | `messages` | Nachricht und Antwort senden, bearbeiten, löschen | 30 | Sekunde |
  | `commands` | Slash-Command ausführen | 10 | 3 Sekunden |
  | `search` | Suche über die Nachrichten | 20 | 3 Sekunden |
  | `reactions` | Reaction setzen und entfernen | 30 | halbe Sekunde |
  | `members` | Mitgliederliste (ihre erste Seite) und die Suche darin | 60 | halbe Sekunde |
  | `member_pages` | die weiteren Seiten der Mitgliederliste, mit `cursor` | 300 | Zehntelsekunde |
  | `pictures` | Avatar und Icon setzen und entfernen | 10 | 30 Sekunden |
  | `notifications` | Stufe, Push-Anmeldung, Liste und Text der Benachrichtigungen | 60 | halbe Sekunde |
  | `exports` | Auskunft über den Account und Export eines Space (Vorschlag, M5) | 5 | 5 Minuten |

- *Die ganze Mitgliederliste.* Seit M5 liest der Client die Liste nie mehr bis zum Ende: Auswahlen und der Filter „Geschrieben von“ suchen auf dem Server (3.15), die Ansicht „Mitglieder“ blättert auf Wunsch. Wer blättert, liest trotzdem eine Liste, keine hundert Aktionen: Die Seiten nach der ersten zählen deshalb in einem eigenen, größeren Eimer. Was von vorn liest, mit leerem Cursor oder mit einer Suche, zählt weiter in `members`. Ein Skript, das sich Cursor selbst baut, statt sie aus der Antwort zu nehmen, bremst nur `member_pages`, zehn Seiten in der Sekunde; zu sehen bekommt es nichts als die Liste, die es ohnehin lesen darf.
- *Antwort.* Wer gebremst wird, bekommt `429 rate_limited` mit `Retry-After` in Sekunden; geprüft wird nach der Session, gezählt je Account. Anders als bei `limit_reached` hilft Warten: Der Client behandelt den Code wie jeden Fehler, nach dem ein neuer Versuch hilft. Abrufe wiederholt er nach seiner üblichen Pause, und was er sonst von selbst wiederholt (Lesestand, Anmeldung für Web Push), wiederholt er auch hier; eine Aktion der Person wiederholt nur sie selbst.
- *Speicher.* Ein Pod vergisst einen Account, sobald dessen Eimer wieder voll ist; was er hält, folgt den Accounts, die gerade handeln. Was er ablehnt, zählt er als `nacho_rate_limited_total` je Klasse.
- *Seltene Aktionen*, exakt in PostgreSQL: höchstens 5 neue Spaces je Account und Tag, 200 Einladungen je Space und Tag (beides seit M1), 200 angemeldete Dateien je Mitglied, Space und Stunde, auch zurückgenommene (3.11), und 1000 Channels je Space (3.5). Die angemeldeten Dateien zählt ein Index über Space, Person und Zeitpunkt (Migration `00010`): Liegt die 200.-neueste Anmeldung in der letzten Stunde, ist die Grenze erreicht, bis sie eine Stunde alt ist. Diese Grenze antwortet deshalb mit `rate_limited` und `Retry-After`, die übrigen mit `limit_reached`.
- *Vor der Anmeldung* bremst Traefik je IP-Adresse alles, was ohne Session erreichbar ist: Keycloak und `/auth/` der Anwendung, im Mittel 20 Anfragen je Sekunde mit einem Stoß von 100 (`ingress.signInRateLimit`). Eine Seite von Keycloak lädt ein gutes Dutzend Dateien, und hinter einer Adresse können viele Personen stehen. Gegen das Raten von Passwörtern hilft zusätzlich der Schutz von Keycloak je Account (5.3).
- *Ausgenommen* ist, was `api` und `worker` selbst bei Keycloak abrufen: Token-Endpunkt, Schlüssel, Beschreibung des Realms und die Abmeldung, mit der `worker` eine hier beendete Session auch dort beendet. Alle Pods kommen von wenigen Adressen, und jede Session erneuert ihr Token alle fünf Minuten; mit der Grenze wären bei einigen tausend Sessions die Anmeldungen aller gebremst. Raten lässt sich dort nichts: Code und Refresh-Token gelten nur mit dem Secret des Clients, und mit Passwort anmelden kann sich am Token-Endpunkt niemand (5.3).
- *Lokal* ist der Spielraum der häufigen Aktionen zwanzigmal so groß (`api.rateLimitFactor`): Die Browser-Tests füllen lange Verläufe in Sekunden. Die Integrationstests prüfen die Bremse mit eigenen, kleinen Werten; die Werte der Produktion gibt es nur hier und in `ratelimit.Defaults`.

### 5.8 Echtzeit

**Verbindung.** Jeder Tab öffnet eine WebSocket-Verbindung zu `realtime`. Sie gilt für alle Spaces des Accounts; dadurch aktualisieren sich die Zähler im Space-Switcher live. Über die Verbindung sendet der Server Events. Der Client sendet nur Flüchtiges: welche Konversation im Vordergrund ist, Tipp-Signal, Aktivität und wessen Status er gerade zeigt.

Was der Client sendet (Vorschlag, in M3 so umgesetzt), steht mit dem Suffix `Signal` in der API-Beschreibung:

| Signal | Bedeutung |
|---|---|
| `activity` | Jemand ist an diesem Tab. Der Client sendet es nach dem Verbinden, wenn dort in den letzten zehn Minuten etwas getan wurde (das Laden der Seite in einem sichtbaren Fenster zählt), und danach höchstens einmal je Minute, solange etwas getan wird. Die Meldung nach dem Verbinden nennt, wie lange das her ist (`idleSeconds`); in jeder späteren zählt die Angabe nicht. Nannte sie ein Alter, meldet der Client die nächste Handlung sofort statt erst nach einer Minute: Bis dahin zählt der Server vom alten Zeitpunkt |
| `focus` | Welche Konversation der Tab im Vordergrund hat, oder keine. Nur für sie hört die Verbindung Tipp-Signale |
| `typing` | Jemand tippt in einer Konversation, gegebenenfalls in einem Thread; mit `stopped`, wenn das Eingabefeld geleert wurde |
| `presence.watch` | Die Mitglieder eines Space, deren Status der Tab gerade zeigt (höchstens 200). Ersetzt die vorige Meldung und wird mit dem Status derer beantwortet, über die der Pod etwas weiß |

Nichts davon ändert etwas in der Datenbank, und nichts wird mit einem Fehler beantwortet: Was der Pod nicht versteht oder nicht erlaubt, übergeht er, damit ein älterer Pod einen neueren Client übersteht. Eine Meldung ist höchstens 16 KiB groß. Eine Verbindung darf 30 Meldungen auf einmal und auf Dauer 10 je Sekunde senden; wer mehr sendet, ist kein Client von uns und wird mit dem Code 1008 getrennt. Ein Lebenszeichen sendet der Client nicht: Der Server prüft die Verbindung mit Pings.

**Verteilung.** `api` speichert eine Änderung in PostgreSQL und veröffentlicht danach ein Event auf NATS. Jeder `realtime`-Pod abonniert genau die Subjects, für die er verbundene Empfänger hat:

| Subject | Inhalt |
|---|---|
| `evt.<space>.conv.<konversation>` | Nachrichten, Reactions, Änderungen an der Konversation |
| `evt.<space>.member.<mitglied>` | Persönliches: zu Konversation hinzugefügt, Lesestand von anderem Gerät, Benachrichtigung |
| `evt.<space>.space` | Space-weites: neue Mitglieder, neue öffentliche Channels, Einstellungen |
| `acct.<account>` | Was den Account über alle Spaces betrifft: Er gehört einem Space neu an oder nicht mehr (Vorschlag, M2) |
| `typ.<space>.conv.<konversation>` | Tipp-Signale |
| `pres.<space>` | Statuswechsel von Mitgliedern |
| `sess.<session>.ended` | Die Session ist beendet. Jeder `realtime`-Pod schließt ihre Verbindungen mit dem Code 4401; der Client meldet sich dann nicht neu an, sondern zeigt die Abmeldung |

Das ist einfaches Publish/Subscribe ohne Speicherung: Was niemand abonniert hat, verwirft NATS sofort. Dauerhaftes läuft nie über NATS, sondern über PostgreSQL und die Job-Warteschlange (5.9). Die beiden letzten Subjects vor `sess.` beschreibt `realtime` selbst, alle anderen `api` nach dem Commit einer Änderung und seit M4 ebenso `worker`, wenn ein Job ändert, was Clients sehen (5.9).

Welche Konversationen ein Mitglied lesen darf, lädt `realtime` beim Verbindungsaufbau aus der Datenbank und hält es über die persönlichen Events aktuell. Wird ein Mitglied entfernt, kündigt der Pod dessen Abonnements sofort.

**Events in M2** (Vorschlag). Außer einer Nachricht und dem eigenen Lesestand trägt kein Event Daten: Es sagt, was sich geändert hat, und der Client lädt es über REST neu, mit der Rechteprüfung dieser Routen. So kann ein Event niemandem etwas zeigen, was er nicht sehen darf, und es gibt für jede Darstellung genau eine Quelle. Eine Nachricht kommt ganz, weil sie häufig ist und nur an die geht, die die Konversation lesen dürfen; der Lesestand kommt ganz, weil er nur an die Geräte des Mitglieds geht, dem er gehört. Seit M3 gibt es daneben das Flüchtige, zu dem es nichts zu laden gibt, weil es nirgends gespeichert ist: `typing` nennt Mitglied und Namen, `presence` den Status. Beides entsteht in `realtime`, nicht in `api`, und geht nur an Verbindungen, die danach gefragt haben und es sehen dürfen.

| Event | Wer es hört | Was der Client tut |
|---|---|---|
| `hello` | die Verbindung, als Erstes | Die Verbindung steht. Nach einer Unterbrechung lädt er, was er zeigt, neu |
| `resync` | alle Verbindungen eines Pods, oder eine einzelne, die erst nachträglich etwas Neues hört | Events können verloren sein: neu laden wie nach einer Unterbrechung |
| `message.created`, `message.updated` | Mitglieder der Konversation | Die Nachricht in den Verlauf setzen; bearbeitete und gelöschte ersetzen die bisherige. Seit M3: Eine Antwort gehört in ihren Thread; `message.updated` kommt auch, wenn jemand reagiert oder antwortet, und nennt bei einer Reaction, wer welches Emoji gesetzt oder entfernt hat. Seit M4: Die Nachricht trägt ihre Dateien, und `message.updated` kommt auch, wenn eine davon freigegeben oder blockiert wird oder ihr Vorschaubild bekommt |
| `threads.changed` (M3) | ein Mitglied auf allen Geräten: bei einer neuen Antwort jeder, der dem Thread folgt; wer folgt, entfolgt oder dort liest, nur selbst | Die Ansicht „Threads“, ihren Zähler und den Thread neu laden |
| `conversation.changed` | Ändert sich der Channel selbst (neu, Name, Thema, Art, archiviert, gelöscht): bei einem öffentlichen Channel alle im Space, sonst die Mitglieder. Kommt oder geht jemand: nur die Mitglieder der Konversation. Ändert jemand seine Benachrichtigungsstufe (M4): nur dieses Mitglied, auf allen Geräten | Die Konversation und ihre Mitglieder neu laden. Gibt es sie für ihn nicht mehr, verschwindet sie |
| `notification.created` (M4) | ein Mitglied auf allen Geräten, wenn eine Nachricht es etwas angeht (3.14) | Dem Service Worker sagen, dass die Seite davon weiß; eine Benachrichtigung zeigen, wenn die Person es will und nicht hinsieht. Das Event nennt Space, Konversation, Nachricht und Grund, nichts aus der Nachricht: Den Text holt die Seite über die API |
| `file.blocked` (M5) | die Person, die eine Datei hochgeladen hat, auf allen Geräten, wenn der Virenscan darin etwas findet (3.11) | Einen Hinweis mit dem Namen der Datei zeigen und sie am Eingabefeld als blockiert markieren, wenn sie dort hängt. Das Event nennt Space, Konversation und Datei, wie jedes Event nicht ihren Inhalt: Den Namen lädt der Client mit der Datei (`GET …/files/{fileId}`), die die Person auch vor dem Senden lesen darf; die Signatur bekommt niemand. Hängt sie an einer Nachricht, kommt deren neuer Stand als `message.updated` |
| `conversations.changed` | ein Mitglied auf allen Geräten; der ganze Space, wenn alle einem Channel beitreten | Die Liste der eigenen Konversationen neu laden, dazu den Verlauf, den er in diesem Space zeigt |
| `read.updated` | ein Mitglied auf allen Geräten | Den Lesestand der Konversation übernehmen |
| `space.changed`, `members.changed` | alle im Space | Einstellungen beziehungsweise Mitglieder neu laden; bei `members.changed` auch die Liste der eigenen Konversationen, über eine Sekunde verteilt |
| `memberships.changed` | der Account, in allen Tabs: wenn er einem Space neu oder nicht mehr angehört, dort eine andere Rolle hat oder sich abwesend meldet (M3) | Die Liste der eigenen Spaces neu laden |
| `typing` (M3) | Verbindungen von Mitgliedern der Konversation, die sie als im Vordergrund gemeldet haben, auch die der tippenden Person | Die Person fünf Sekunden lang als tippend zeigen, sich selbst nie |
| `presence` (M3) | Verbindungen von Mitgliedern des Space, die das Mitglied als gezeigt gemeldet haben | Den Status der genannten Mitglieder übernehmen |

Eine Nachricht in einem Event zeigt die Zähler je Emoji, aber nicht, ob der Empfänger selbst reagiert hat: Das Event geht an alle gleich. Der Client behält, was er dazu weiß, und liest aus der genannten Reaction, wenn ein anderes eigenes Gerät sie gesetzt hat. Bei einer neuen Antwort kommen drei Events in dieser Reihenfolge: die Antwort (`message.created`), die Ausgangsnachricht mit einer Antwort mehr (`message.updated`) und `threads.changed` an jeden, der folgt. Das letzte ist ein Event je Folgendem; ob das bei Threads mit sehr vielen Folgenden trägt, messen die Lasttests (4.1) noch nicht.

Wird ein öffentlicher Channel privat, geht `conversation.changed` noch einmal an den ganzen Space: Wer nicht dazugehört, erfährt so, dass es den Channel für ihn nicht mehr gibt.

Wer in einem Channel kommt und geht, erfahren nur dessen Mitglieder, auch wenn er öffentlich ist: Sonst lüde bei jedem Beitritt jeder Browser des Space den Channel neu. Die Mitgliederzahl eines öffentlichen Channels, dem jemand nicht angehört, stimmt deshalb erst beim nächsten Laden. Tritt jemand dem Space bei, verlässt ihn oder wird entfernt, gibt es kein Event je Channel: Der Space hört `members.changed`, und ein Channel, in dem alle sind, sagte ihm dasselbe noch einmal. Der Client lädt darauf die Liste seiner Konversationen einmal neu, denn mit den Mitgliedern ändern sich die Mitgliederzahlen der Channels und Namen und Status in Direktnachrichten. Weil alle Browser des Space das Event im selben Augenblick hören, wartet jeder vorher eine zufällige Frist von bis zu einer Sekunde. Ob das bei großen Spaces genügt, ist nicht gemessen: Die Lasttests (4.1) verbinden erst, wenn alle beigetreten sind. Events für Einladungen und für den geänderten Namen eines Accounts gibt es noch nicht; diese Listen laden beim Öffnen.

**Was eine Verbindung hört.** `realtime` fragt die Datenbank, welchen Spaces und Konversationen der Account angehört (5.5), und hört für die Verbindung genau diese Subjects. Der Abgleich läuft beim Verbindungsaufbau, bei jedem `conversations.changed` und `memberships.changed` für diesen Account, bei `resync` und zur Sicherheit etwa alle fünf Minuten zusammen mit der Prüfung der Session. Ein Pod hält je Subject ein Abonnement für alle seine Verbindungen.

- Was zwischen der Antwort der Datenbank und dem Moment committet wird, in dem NATS die neuen Subjects kennt, hat sein Event veröffentlicht, bevor die Verbindung es hören konnte. Nennt eine Antwort ein neues Subject, auf dem ein solches Event ankommt (Account, Space, Mitglied), fragt `realtime` deshalb sofort noch einmal, bis eine Antwort keines mehr nennt, mit höchstens drei Abfragen je Abgleich: Diese letzte Antwort kam, als die Verbindung schon alles hörte, was sie nennt, und jede spätere Änderung erreicht sie als Event. Findet nach einem Event erst eine spätere Abfrage etwas Neues, kann dessen eigenes Event verloren sein: Die Verbindung bekommt dann `resync`. Nennt auch die dritte Antwort noch Neues, fragt die Verbindung wie nach einer Datenbank, die nicht antwortete, bald erneut. Eine neue Konversation allein lässt nicht noch einmal fragen: Dort kommt kein solches Event an, und was dort gesagt wurde, lädt der Browser nach dem Event, das ihm die Konversation meldet. Beim Verbindungsaufbau sind es damit zwei Abfragen statt einer; scheitert erst die zweite, behält die Verbindung, was die erste ergab, und fragt wie beim Abgleich erneut.
- Antwortet die Datenbank beim Abgleich nicht, behält die Verbindung, was sie hat, und fragt nach zwei Sekunden erneut, danach in wachsenden Abständen bis zu einer Minute. Ein Event, das in der Zwischenzeit ohnehin fragen lässt, verschiebt diese Abstände nicht und verlängert sie nicht.
- Hört eine Verbindung nach einem Abgleich etwas Neues, für das kein Event kam, hat der Browser seitdem nicht neu geladen. Diese eine Verbindung bekommt dann `resync`, und zwar sobald sie alles hört, was sie soll: Gelingt der Abgleich nur zum Teil, bleibt das `resync` geschuldet, bis der Rest folgt oder entfällt. Dasselbe gilt, wenn bei einem Event die Datenbank nicht antwortete: Der Browser lud, bevor die Verbindung dem Event folgen konnte, und bekommt `resync`, sobald sie es kann.
- Bekannte Lücke: Geht das Event zu einem Beitritt verloren und holt ein anderes Event desselben Accounts den Abgleich nach, bevor die regelmäßige Prüfung es tut, hört die Verbindung die Konversation, ohne dass der Browser je `resync` bekommt; der Server weiß nicht, ob das Event den Beitritt schon gemeldet hat. Die Konversation erscheint dann mit ihrer nächsten Nachricht oder beim nächsten Laden.
- Hört eine Verbindung nach einem Abgleich nur weniger als vorher, bekommt der Browser nichts. Meist gibt es den Channel oder den Space nicht mehr, und davon hat er gehört; ein `resync` ließe sonst nach jeder Löschung alle Beteiligten Minuten später alles neu laden. Ging stattdessen das Event zum eigenen Abgang verloren, zeigt der Browser die Konversation, bis er das nächste Mal lädt; der Server lehnt dort alles ab, und wer sie öffnet, erfährt, dass es sie für ihn nicht mehr gibt.
- `resync` prüft für jede Verbindung auch die Session: Das Event, das eine Session beendet, kann in derselben Lücke verloren gegangen sein. Antwortet die Datenbank dabei oder schon beim Verbindungsaufbau nicht, fragt die Verbindung in denselben Abständen erneut wie beim Abgleich und zusätzlich mit jedem Event, das sie ohnehin die Datenbank fragen lässt.
- Was viele Verbindungen im selben Augenblick die Datenbank fragen ließe, gibt der Pod verteilt weiter: ein `conversations.changed` an einen ganzen Space über etwa zwei Sekunden, `resync` an alle über etwa zehn.

- Kommt jemand dazu, ist das Event, das seine Verbindung an neue Subjects hängt, das letzte seiner Änderung, und `realtime` gibt es dem Browser erst weiter, wenn die Verbindung die neuen Subjects hört und NATS das bestätigt hat. Was der Browser daraufhin lädt, ist damit nie älter als das, was er von da an hört.
- Geht jemand (Space verlassen, entfernt, deaktiviert, Channel verlassen), ist dieses Event das erste seiner Änderung, und `realtime` verwirft für die Verbindung, was danach auf einem Subject ankam, dem sie nicht mehr folgt. Wer geht, hört also, dass er gegangen ist, und nichts von dem, was sein Abgang dort auslöst. Sein Browser müsste sonst nachladen, was es für ihn nicht mehr gibt.
- Alle Events eines Pods laufen durch eine Warteschlange und kommen in der Reihenfolge an, in der `api` sie veröffentlicht hat, auch über Subjects hinweg.
- Wird ein Mitglied entfernt oder verlässt es einen Channel, hört seine Verbindung nach dem nächsten Abgleich nichts mehr davon. Bis dahin, für Millisekunden, kann sie noch eine Nachricht erhalten, die in diesem Augenblick geschrieben wird. Das ist hingenommen: Bis zu diesem Augenblick durfte die Person alles dort lesen.

**Zustellgarantie.** Events sind eine Beschleunigung, nicht die Quelle der Wahrheit. Geht eines verloren oder war der Client getrennt, erkennt er die Lücke an der Sequenznummer oder am Neuaufbau der Verbindung und lädt über REST nach: Konversationsliste mit Lesestand und den sichtbaren Ausschnitt des Verlaufs.

Was dabei schiefgehen kann, und was dann geschieht (Vorschlag, M2):

- `api` erreicht NATS nicht: Die Änderung ist gespeichert. Die Events der ersten Augenblicke hält der Pod zurück (bis 1 MiB) und sendet sie, sobald NATS wieder da ist; ein kurzer Aussetzer kostet so nur Zeit. Was darüber hinausgeht, entfällt und wird gezählt (`nacho_events_failed_total`). Niemand wiederholt es, und ein langer Ausfall endet nicht mit einem Schwall alter Events.
- Eine Verbindung zu NATS, die ohne Abschied abreißt, bemerkt jede Rolle nach etwa einer halben Minute (Ping alle 10 Sekunden, zwei ohne Antwort). Kann ein Pod nicht an NATS schreiben, hält das eine Anfrage höchstens 2 Sekunden auf.
- Ein `realtime`-Pod verliert die Verbindung zu NATS, startet, bevor NATS erreichbar ist, oder bekommt mehr, als er verarbeiten kann: Er weiß nicht, was fehlt, und schickt deshalb allen seinen Clients `resync`. Sie laden neu wie nach einer eigenen Unterbrechung.
- Ein Browser nimmt Events langsamer ab, als sie kommen: Der Pod wartet nie auf ihn. Sind 256 Events für eine Verbindung aufgelaufen, schließt er sie mit dem Code 1013 („später wieder“); der Client verbindet sich neu und lädt nach.
- Unbekannte Typen von Events übergeht der Client, damit ein neuerer Server ihn nicht stört (4.4).

**Tipp-Anzeige.** Rein flüchtig, ohne Datenbank und ohne REST-Aufruf:

1. Solange jemand tippt, sendet der Client über die WebSocket-Verbindung höchstens alle 3 Sekunden ein Tipp-Signal mit Konversation und gegebenenfalls Thread.
2. Der `realtime`-Pod prüft, ob die Verbindung die Konversation hört (das weiß er aus dem Abgleich mit der Datenbank, siehe „Was eine Verbindung hört“), begrenzt die Rate und veröffentlicht das Signal auf `typ.<space>.conv.<konversation>`.
3. Jeder Pod abonniert dieses Subject nur für Konversationen, die einer seiner Clients gerade im Vordergrund hat. Sieht niemand die Konversation, verwirft NATS das Signal ohne weitere Kosten.
4. Der empfangende Client zeigt die Person als tippend und startet für sie einen Timer von 5 Sekunden. Jedes weitere Signal setzt ihn zurück. Läuft er ab oder trifft eine Nachricht der Person ein, verschwindet die Anzeige.
5. Ein Stopp-Signal gibt es nur als Beschleunigung, wenn das Eingabefeld geleert wird. Verlassen kann sich darauf niemand, deshalb der Timer.

Der Zustand liegt im Client in einem kleinen Store neben dem Daten-Cache, nicht in React Query, und überlebt keinen Seitenwechsel.

Im Einzelnen (Vorschlag, in M3 so umgesetzt):

- Das Signal auf NATS ist schon das Event für die Browser: Der Pod der tippenden Person setzt Mitglied und Namen ein, die empfangenden Pods reichen es ungelesen weiter. Der Name ist der, den die Verbindung beim letzten Abgleich gelesen hat; nach einer Umbenennung kann er bis zu fünf Minuten alt sein.
- Tippen darf, wer die Konversation hört, also ihr angehört. Ob jemand dort schreiben darf (archivierter Channel), prüft der Pod nicht: Das Eingabefeld gibt es dort nicht, und ein Signal ohne Nachricht schadet nicht.
- Eine Verbindung hat höchstens eine Konversation im Vordergrund und hört Tipp-Signale nur von einer, die sie auch sonst hört. Verlässt das Mitglied die Konversation oder wird entfernt, endet das mit dem nächsten Abgleich.
- Von den Tipp-Signalen einer Verbindung gibt der Pod fünf auf einmal und auf Dauer eines je Sekunde weiter; der Rest entfällt.
- Auch die tippende Person bekommt ihr Signal, wenn sie die Konversation im Vordergrund hat; der Client zeigt sich selbst nicht. Ein zweites Gerät derselben Person zeigt sie ebenfalls nicht.

**Presence.** Solange ein Account mindestens eine Verbindung hat, hält der `realtime`-Pod dessen Status in einem Schlüssel-Wert-Speicher von NATS frisch. Der Speicher liegt nur im Arbeitsspeicher und verwirft Einträge, die 60 Sekunden lang nicht aufgefrischt wurden. Wechsel zwischen online, abwesend und offline werden auf `pres.<space>` veröffentlicht. Clients melden, welche Mitglieder sie gerade sehen, bekommen nur deren Wechsel und fragen den Status dieser Mitglieder einmal je Minute ab; fällt ein Pod aus, verfällt der Status von selbst und fällt bei der nächsten Abfrage auf.

Im Einzelnen (Vorschlag, in M3 so umgesetzt):

- Ein Mitglied kann über mehrere Tabs mit mehreren Pods verbunden sein. Sein Eintrag im Speicher (Schlüssel `<space>.<mitglied>`) hält deshalb je Pod einen Teil: dessen Sicht (online oder abwesend) und wann er sie zuletzt geschrieben hat. Jeder Pod ändert nur seinen Teil, und zwar nur, wenn der Eintrag seit dem Lesen unverändert ist; sonst liest er neu und versucht es wieder. Der Status des Mitglieds ist, was die Teile zusammen sagen: online, wenn ein Pod es sagt, sonst abwesend, wenn es einen Teil gibt, sonst offline. Teile, die älter als eine Minute sind, zählen nicht; wer als Nächster schreibt, nimmt sie heraus. Das Alter misst jeder Pod an seiner eigenen Uhr: Gehen die Uhren zweier Pods um mehr als etwa 40 Sekunden auseinander, zählt der Teil des einen für den anderen nicht.
- Ein Pod sagt „online“ für ein Mitglied, wenn es sich nicht von Hand abwesend gemeldet hat und an einer seiner Verbindungen in den letzten zehn Minuten etwas getan wurde. Das sagt `activity`; mit `idleSeconds` nennt die erste Meldung einer Verbindung, wie lange es her ist, damit eine neue Verbindung die zehn Minuten nicht von vorn zählt. In jeder späteren Meldung zählt die Angabe nicht, und mehr als zehn Minuten zählen wie zehn: Eine Verbindung, die jedes Mal „vor einer Weile“ sagte, schaltete ihr Mitglied mit jeder Meldung zwischen online und abwesend um, jedes Mal ein Schreibvorgang und ein Wort an alle, die es beobachten. Der Pod schreibt seinen Teil bei jedem Wechsel einmal und sonst alle 20 Sekunden neu.
- Zwei Fristen halten die Anzeige ruhig: Nach dem Ende der letzten Verbindung eines Mitglieds wartet der Pod fünf Sekunden, bevor er seinen Teil herausnimmt, und über eine neue Verbindung schreibt er erst nach einer Sekunde, in der ihr Browser sagt, ob jemand da ist. Wer die Seite neu lädt oder beim Rollout den Pod wechselt, ist dazwischen weder offline noch abwesend. Ein Pod, der herunterfährt, nimmt aus demselben Grund nichts heraus; seine Teile verfallen.
- Ändert ein Pod seinen Teil, veröffentlicht er den neuen Status des Mitglieds mit der Revision des Eintrags auf `pres.<space>`. Ein Pod hört dieses Subject, solange eine seiner Verbindungen Mitglieder des Space beobachtet, behält je Mitglied das Wort mit der höchsten Revision und reicht einen Wechsel an die Verbindungen weiter, die das Mitglied beobachten.
- Eine Verbindung beobachtet höchstens 200 Mitglieder eines Space, dem ihr Account angehört. Von ihren Listen nimmt der Pod fünf auf einmal und auf Dauer eine je Sekunde an; der Rest entfällt, denn jede Liste kann 200 Abfragen im Speicher auslösen. Was der Pod in den letzten 30 Sekunden gelesen oder gehört hat, fragt er nicht erneut ab. Die Antwort nennt den Status derer, über die er etwas weiß; wen sie auslässt, über den sagt sie nichts, auch nicht, dass er offline sei. Der Client behält, was er zuletzt hörte, höchstens zweieinhalb Minuten (zwei ausgebliebene Antworten und etwas Luft) und zeigt danach keinen Status, statt einen alten für den aktuellen auszugeben. Liest der Pod für eine Verbindung einen anderen Status, als er kannte, erfahren es auch die anderen, die das Mitglied beobachten. Die Abfrage läuft neben der Verbindung, die inzwischen weiter Events zustellt.
- Fällt ein Pod aus, sagt niemand, dass seine Mitglieder offline sind: Ihre Teile verfallen nach einer Minute, und die Clients merken es mit ihrer nächsten Abfrage. Deshalb wiederholt der Client `presence.watch` einmal je Minute.
- Antwortet der Speicher nicht, läuft alles andere weiter. Der Pod lässt ihn fünf Sekunden in Ruhe und sagt in dieser Zeit nichts über Mitglieder, die er nicht kennt. Jede solche Pause zählt `nacho_presence_store_failures_total` und steht einmal im Log. Keine Pause ist, was am Speicher nicht liegt: Endet eine Verbindung, während für sie gefragt wird, geschieht nichts weiter; verliert der Pod beim Schreiben wiederholt gegen andere, versucht er es für dieses Mitglied nach einer Sekunde erneut. Verliert NATS den Speicher ganz (Neustart aller Knoten), legt der nächste Zugriff ihn neu an, und binnen einer halben Minute haben die Pods ihn wieder gefüllt; bis zu einer Minute lang kann ein Wechsel untergehen, weil die Revisionen von vorn zählen.
- Last: ein Schreibvorgang je verbundenem Mitglied und Space alle 20 Sekunden, ein Lesevorgang je beobachtetem Mitglied und Pod höchstens alle 30 Sekunden. Bei 10 000 Verbindungen scheiterte lokal kein Schreib- und kein Lesevorgang (4.1); 100 000 sind nicht gemessen. Ein Eintrag belegt etwa 200 Byte.
- Seit M4 liest auch `worker` den Speicher, bevor er einen Push oder eine E-Mail vormerkt (3.14, 5.9). Er liest wie ein Pod, was die Teile zusammen sagen, und schreibt nie: Wer verbunden ist, weiß nur `realtime`.
- Geprüft mit drei Knoten ohne Volumes (NATS 2.15.3 in Containern): Der Neustart eines Knotens, auch dessen, mit dem der Pod verbunden ist, unterbricht den Speicher nicht; nach dem Neustart aller drei war er nach etwa fünf Sekunden wieder benutzbar. Im lokalen Cluster läuft nur ein Knoten.

**Rollouts.** Ein Pod, der beendet wird, nimmt keine neuen Verbindungen an und fordert seine Clients gestaffelt zum Neuverbinden auf. Clients verbinden sich mit zufälliger Verzögerung neu, damit nicht alle gleichzeitig auf die verbleibenden Pods treffen. Der Pod verteilt die Aufforderungen gleichmäßig über 60 % der Zeit, die ihm bleibt (Vorschlag, M2); der Rest gehört dem Abbau der Verbindungen.

**Grenze je Pod** (Vorschlag, M5). Eine Verbindung kostet einen `realtime`-Pod rund 120 KB Arbeitsspeicher, gemessen mit dem Lasttest (4.1). Ein Pod nimmt deshalb höchstens `realtime.maxConnections` Verbindungen an, im Chart 5000 bei einer Grenze von 1 GiB. Den Handshake darüber beantwortet er mit `503` und `Retry-After` und zählt ihn in `nacho_realtime_refused_total`; der Client versucht es nach seiner gestreuten Wartezeit wieder, meist bei einem anderen Pod. Ohne die Grenze beendete Kubernetes einen vollen Pod wegen Speichers, und alle seine Verbindungen bauten sich zugleich neu auf; das ist im Lasttest mit 10 000 Verbindungen an einem Pod geschehen. Die Autoskalierung nach Verbindungen muss unter der Grenze zielen, sonst lehnt der Chart ab (7.1). Jede Rolle gibt außerdem der Laufzeit von Go 90 % der Speichergrenze ihres Containers als weiche Grenze (`GOMEMLIMIT`), damit die Speicherbereinigung aufräumt, bevor der Container an seine Grenze stößt; ein gesetztes `GOMEMLIMIT` geht vor.

### 5.9 Hintergrundverarbeitung

Folgeaktionen einer Änderung (Benachrichtigungen berechnen, E-Mail senden, Datei prüfen, Vorschaubild erzeugen) sind Jobs in einer Warteschlange, die in PostgreSQL liegt (River). Der Job wird in derselben Transaktion wie die Änderung eingetragen: Entweder gibt es beides oder keines, ohne eigene Outbox-Tabelle und ohne zweites System für Warteschlangen. Worker verarbeiten Jobs mindestens einmal; jeder Job ist so gebaut, dass eine Wiederholung nichts doppelt auslöst.

Jobs bis M2:

| Job | Wann | Aufgabe |
|---|---|---|
| `session_cleanup` | stündlich | Abgelaufene Sessions entfernen |
| `identity_provider_logout` | bei jeder Abmeldung | Die Sitzung bei Keycloak beenden (5.3) |
| `invitation_email` | Einladung per E-Mail, auch erneuert | Die E-Mail mit dem Link senden. Der Link steht verschlüsselt im Job, die Einladung selbst kennt nur seinen Hash. Ist die Einladung inzwischen angenommen, zurückgezogen oder erneuert, sendet der Job nichts |
| `owner_notice` | Owner ernannt, herabgestuft, deaktiviert oder reaktiviert, Space gelöscht oder wiederhergestellt | Je Owner eine E-Mail (3.3); auch an die Person, die gerade herabgestuft oder deaktiviert wurde. Ist der Space wiederhergestellt, bevor der Hinweis auf die Löschung hinausging, entfällt dieser |
| `space_purge` | stündlich | Gelöschte Spaces nach Ablauf der Frist endgültig entfernen. Scheitert einer, kommen die übrigen trotzdem dran, und der Job meldet den Fehler |
| `invitation_cleanup` | täglich | Einladungen löschen, die seit 30 Tagen abgelaufen oder zurückgezogen sind (3.4) |
| `conversation_purge` | ein Channel wird gelöscht | Den Channel mit Mitgliedschaften und Nachrichten entfernen (3.5). Sichtbar ist er schon seit der Löschung nicht mehr; der Job räumt nur auf, damit das Entfernen vieler Nachrichten keine Anfrage aufhält. Ist der Space inzwischen endgültig entfernt, ist nichts mehr zu tun. Gibt die Warteschlange den Job nach allen Versuchen auf, bleibt der Channel unsichtbar, aber gespeichert, bis jemand den Job neu anstößt; dafür gibt es einen Alarm (4.4) |

Jobs seit M4 (Vorschlag):

| Job | Wann | Aufgabe |
|---|---|---|
| `file_scan` | ein Upload ist bestätigt | Die Datei prüfen und freigeben oder blockieren (5.10). Seit M5 mit ClamAV; ohne Scanner gibt der Job jede Datei als „nicht geprüft“ frei. Für ein geprüftes Bild trägt er in derselben Transaktion `file_thumbnail` ein. Eigene Warteschlange (`scans`, vier Jobs je Pod, Vorschlag M5): Ein Scanner, der nicht antwortet, hält keine anderen Jobs auf. Zehn Versuche mit wachsendem Abstand, zusammen etwa vier Stunden; so lange bleibt die Datei gesperrt, danach gibt die Warteschlange den Job auf, und `file_cleanup` trägt ihn neu ein. Je Datei gibt es höchstens einen Job, der nicht beendet ist (Vorschlag, M5). Findet ein Lauf die Datei schon beurteilt, meldet er ihren Stand noch einmal an die Konversation: Der Lauf davor kann nach seiner Transaktion gescheitert sein |
| `file_thumbnail` | ein Bild ist freigegeben | Das Bild lesen, seine Maße und das Vorschaubild speichern. Der Job läuft in einer eigenen Warteschlange (`images`) mit zwei Jobs je Pod, weil jeder ein ganzes Bild im Arbeitsspeicher hält. Ein Bild, das sich nicht lesen lässt oder die Grenzen überschreitet (3.11), bleibt ohne Vorschaubild; das ist kein Fehler und wird nicht wiederholt |
| `file_cleanup` | stündlich | Dateien zurücknehmen, die seit 24 Stunden hochgeladen und nicht gesendet sind; für Dateien, die seit über einer Stunde auf ihre Prüfung warten, `file_scan` eintragen, wo die Warteschlange ihn aufgegeben hat (Vorschlag, M5); Objekte und Zeilen der Dateien entfernen, die seit 30 Tagen gelöscht sind, erst das Objekt, dann die Zeile. Zu einem Bild ohne vermerktes Vorschaubild löscht der Job beide möglichen Vorschaubilder mit: Ein Lauf von `file_thumbnail`, der nach dem Speichern scheiterte, hat es nicht vermerkt, und der nächste findet die gelöschte Datei nicht mehr |
| `account_delete` | ein Account wird gelöscht (Vorschlag, M5) | Die Löschung im Objektspeicher markieren (7.4), die Person bei Keycloak löschen, sie aus jedem Space nehmen und die Zeile des Accounts löschen (5.3). Jeder Schritt lässt sich wiederholen; ein Lauf dauert höchstens fünf Minuten |
| `account_deletions_redo` | alle 15 Minuten und beim Start von `worker` (Vorschlag, M5) | Jede Löschung neu beginnen, die der Objektspeicher kennt und die Datenbank nach einem Neuaufbau nicht mehr; Markierungen nach 90 Tagen entfernen (7.4) |
| `space_files_purge` | 30 Tage, nachdem ein Space endgültig entfernt wurde | Alles unter dem Präfix des Space im Objektspeicher entfernen. Die Zeilen der Dateien sind mit dem Space schon weg; ihre Objekte bleiben wie alle gelöschten 30 Tage (7.4) |
| `search_index` | die Suchsprache eines Space ändert sich | Den Suchindex des Space neu schreiben (5.11): in der Reihenfolge der Nachrichten, 500 je Transaktion, jede mit der Sprache, die der Space dann hat. Ein Lauf schreibt höchstens 50.000 Nachrichten und trägt für den Rest einen Job ein, der dort weitermacht; so hält kein Lauf einen Platz der Warteschlange über Minuten |
| `search_sweep` | alle 15 Minuten und beim Start | In den Suchindex schreiben, was noch nicht darin steht: die Nachrichten aus der Zeit vor der Suche und was ein Pod des vorigen Release während eines Rollouts speichert. Die Migration, die den Index anlegt, füllt ihn deshalb nicht selbst (Migrationen bleiben kurz). Der Job fragt über alle Spaces, wo etwas aussteht, höchstens 100 je Lauf, und schreibt dann je Space; scheitert einer, kommen die übrigen trotzdem dran |
| `message_notify` | eine Nachricht ist gesendet | Bestimmen, wen sie etwas angeht (3.14), je Mitglied die Benachrichtigung speichern, `notification.created` melden und in derselben Transaktion vormerken, was auf anderen Wegen folgt: `push_wake` für wen nicht verbunden ist, `notification_digest` für wen nicht online ist. `api` trägt den Job mit der Nachricht ein, damit das Senden in einem großen Channel nicht für seine Benachrichtigungen zahlt. Er nimmt zuerst, wen die Nachricht mit Namen nennt, und geht dann die übrigen Mitglieder in Seiten von 500 durch, höchstens 20 Seiten; eine Wiederholung benachrichtigt niemanden doppelt. Jede Seite ist eine kurze Transaktion: Sie hält Konversation und Nachricht in der Reihenfolge fest, in der jede Transaktion sie sperrt, prüft dabei neu, ob es die Nachricht noch gibt und wer der Konversation noch angehört und sie nicht stumm gestellt hat, und trägt alle Folgejobs der Seite mit höchstens drei Anweisungen in fester Reihenfolge ein. Zwei Läufe dieses Jobs und wer in der Konversation sendet, warten so höchstens der eine auf den anderen, nie gegenseitig, und nur so lange, wie eine Seite braucht |
| `push_wake` | ein Mitglied, das nicht verbunden ist, wird benachrichtigt | Die angemeldeten Browser des Accounts wecken (unten), alle nebeneinander. Wartet schon ein Job für den Account, kommt innerhalb von fünf Sekunden kein zweiter dazu: Ein Push sagt nur, dass es Neues gibt. Läuft der Job schon, hat er die Browser vielleicht geweckt, bevor sie das Neue lesen konnten; dann folgt ein weiterer Job, frühestens fünf Sekunden später und mit dem Takt der Warteschlange nach bis zu zehn. Ein solcher Nachzügler weckt meist Browser, die schon alles gezeigt haben; der Service Worker stellt dann die neueste Benachrichtigung noch einmal hin (3.14). Ein Job, der nie endet, weil sein Pod starb, hält die Pushes seines Accounts so höchstens diese Zeit auf. Höchstens drei Versuche, und wiederholt wird nur, wenn kein Browser erreicht wurde; ein Push, der Stunden später käme, ist wenig wert, und die E-Mail folgt ohnehin. Eigene Warteschlange (`push`, zehn Jobs je Pod): Ein Push-Dienst, der nicht antwortet, hält keine anderen Jobs auf |
| `notification_digest` | 15 Minuten nach einer Benachrichtigung an ein Mitglied, das nicht online war | Die E-Mail über Ungelesenes senden (3.14) und vermerken, was sie abdeckt. Innerhalb der Frist steht ein Job je Mitglied und Space für alle Benachrichtigungen; ist die älteste beim Lauf jünger als 15 Minuten, weil die früheren gelesen sind, wartet der Job den Rest ab. Der Job merkt zuerst vor, was er ansieht, und nur das gilt nach der E-Mail als gesagt: Was eine andere Transaktion speichert, während die E-Mail hinausgeht, wartet auf die nächste. Die Vormerkung gehört dem Job: Ein zweiter Job desselben Mitglieds, der der nächsten Viertelstunde, findet neben ihm nichts Eigenes und schreibt keine zweite E-Mail über dasselbe. Was ein Job vorgemerkt und zehn Minuten nicht mehr angefasst hat, weil er aufgegeben hat, übernimmt der nächste. Die E-Mail geht hinaus, bevor sie vermerkt wird: Ein Abbruch dazwischen sendet sie lieber zweimal als nie. Eigene Warteschlange (`digests`, vier Jobs je Pod): Ein Mailserver, der nicht antwortet, hält keine anderen Jobs auf |
| `notification_cleanup` | täglich | Benachrichtigungen entfernen, die älter als 30 Tage sind: Bis dahin sind sie gelesen oder werden es nicht mehr. In Schüben über alle Spaces, ohne einen Space zu sperren. Bleibt nach einer Million Zeilen noch etwas übrig, macht der Job eine Minute später weiter und sagt das im Log |

**Rückstand** (Vorschlag, M4). Jeder Pod von `worker` meldet als `nacho_jobs_waiting`, wie viele Jobs bereitstehen und auf einen Worker warten, je Warteschlange (`default`, `images`, `digests`, `push`, seit M5 `scans`). Was läuft, was auf seinen Zeitpunkt oder seinen nächsten Versuch wartet, zählt nicht. Danach skaliert die Rolle (7.1).

- Der Pod zählt, wenn seine Metriken abgefragt werden, mit einer Frist von zwei Sekunden und je Warteschlange bis höchstens 10 000: Ab da heißt die Zahl „mindestens“, und das Zählen bleibt billig, wie weit eine Warteschlange auch zurückliegt.
- Jeder Pod zählt die ganze Warteschlange, alle melden also dasselbe. Wer die Metrik liest, nimmt je Warteschlange den höchsten Wert der Pods, nie ihre Summe.
- Antwortet die Datenbank nicht, fehlt die Metrik, statt eine Zahl zu nennen, die nicht stimmt; die übrigen Metriken des Pods kommen weiter.
- Ein Alarm meldet eine Warteschlange, die eine halbe Stunde lang nicht leer wird, und einen `worker`, dem die Metrik fehlt (4.4).

**Aufgegebene Jobs** (Vorschlag, M5). `nacho_jobs_discarded` nennt je Art, wie viele Jobs die Warteschlange in den letzten 24 Stunden nach dem letzten Versuch aufgegeben hat. Gezählt wird wie beim Rückstand: beim Abfragen, die ganze Warteschlange, ohne Antwort der Datenbank gar nicht. Ein solcher Job tut von selbst nichts mehr; der Alarm daran (4.4) endet einen Tag nach dem letzten aufgegebenen Job oder sobald jemand ihn neu anstößt.

Ändert ein Job, was Clients sehen (den Stand einer Datei, eine neue Benachrichtigung), meldet `worker` das wie `api` nach dem Commit über NATS. Seit M4 hat `worker` dafür eine Verbindung zu NATS und den Zugang zum Objektspeicher. Der Job ändert zuerst die Datei und zählt danach, in einer eigenen Transaktion, die Fassung der Nachricht hoch: Beide Zeilen zugleich zu sperren, kreuzte die Reihenfolge, in der das Löschen einer Nachricht sie nimmt.

**Web Push** (Vorschlag, M4). `worker` weckt Browser nach RFC 8030 mit einer leeren Anfrage an die Adresse, die der Browser bei seinem Push-Dienst bekommen hat. Wer sendet, sagt ein Token nach VAPID (RFC 8292), signiert mit dem privaten Schlüssel der Umgebung (P-256); den öffentlichen bekommt der Browser, bevor er sich anmeldet. Weil kein Push eine Nutzlast trägt, entfällt deren Verschlüsselung und mit ihr die einzige Stelle, für die es eine Bibliothek bräuchte (6). Im Einzelnen:

- Die Adresse kommt vom Browser, also von außen. Der Server nimmt sie nur an und ruft sie nur auf, wenn sie zu einem Push-Dienst gehört, den er kennt: `fcm.googleapis.com` (Chrome, Edge und Verwandte), `push.services.mozilla.com` (Firefox), `push.apple.com` (Safari), `notify.windows.com` (Edge unter Windows), jeweils der Name selbst oder einer darunter, nur über HTTPS am Port 443, ohne Benutzerangabe und höchstens 1000 Zeichen lang. Weitere Dienste lässt der Betrieb zu (7.1). Weiterleitungen folgt der Server nicht. So kann niemand `worker` einen Host oder Port im Cluster aufrufen lassen.
- Die Adresse ist ein Geheimnis des Browsers: Sie steht weder im Log noch in einer Fehlermeldung der Warteschlange, nur der Status der Antwort.
- Antwortet der Push-Dienst mit `404` oder `410`, hat der Browser die Adresse zurückgezogen; der Server vergisst sie. Ein Push bleibt beim Push-Dienst höchstens 24 Stunden liegen und ersetzt dort einen früheren, der noch wartet: Ein Gerät, das einen Tag aus war, wird einmal geweckt.
- Ohne Schlüssel (`push.enabled=false`) bietet die Umgebung kein Web Push an: Die API nennt keinen öffentlichen Schlüssel, kein Browser meldet sich an, und nichts wird gesendet. Alles andere läuft.
- Antwortet der Speicher der Presence einem Job nicht, zählt `nacho_presence_read_failures_total` jede Frage, und im Log steht es höchstens einmal je Minute, Pod und Art des Jobs.

**E-Mails der Anwendung** (Vorschlag). Einladungen und Hinweise an Owner verschickt `worker` über SMTP, mit der Standardbibliothek von Go. Jede hat seit M4 zwei Fassungen desselben Briefs, reinen Text und eine gestaltete in HTML mit den Farben des Clients; keine sagt mehr als die andere. Nichts wird nachgeladen: keine Bilder, keine Schriften, kein Zählpixel, und der Link steht in beiden ausgeschrieben da. Die Sprache ist die des Empfängers, wenn sein Account eine gewählt hat; sonst die der Person, die die E-Mail ausgelöst hat (ihre gewählte Sprache, ersatzweise die ihres Browsers); sonst Englisch. Meldet der Mailserver, dass es an der Adresse liegt (erweiterter Statuscode für ein unbekanntes, geschlossenes oder umgezogenes Postfach oder eine Domain ohne Postfächer), gibt der Job auf, statt es tagelang zu wiederholen. Alles andere wird wiederholt, auch ein nicht erreichbarer Server und jede Ablehnung ohne diesen Grund: Mailserver lehnen den Empfänger auch dann endgültig ab, wenn sie Absender, Relay oder Kontingent meinen, und ein solcher Fehler in der eigenen Einrichtung darf die E-Mails dieser Zeit nicht kosten. Was der Mailserver antwortet, steht weder im Log noch in der Warteschlange, nur Antwortcode und Statuscode: Die Antwort nennt oft die Adresse. Seit M4 kommt die E-Mail über Ungelesenes dazu (3.14); ihre Sprache ist die des Empfängers, sonst Englisch. Die E-Mails zu Registrierung, Passwort und Adresse verschickt weiterhin Keycloak.

### 5.10 Dateien und Virenscan

**Ablauf eines Uploads.**

1. Der Client meldet Name und Größe an. `api` prüft Limits und Kontingent, legt die Datei mit Status „hochladen“ an und antwortet mit einer signierten URL, die nur das Hochladen genau dieses Objekts erlaubt.
2. Der Client lädt direkt in den Objektspeicher und bestätigt. `api` prüft, dass das Objekt da und so groß ist wie angemeldet, liest den tatsächlichen Dateityp an seinem Anfang ab, setzt den Status auf „wird geprüft“ und trägt in derselben Transaktion den Prüf-Job ein.
3. Ein Worker liest das Objekt als Datenstrom aus dem Objektspeicher und reicht ihn an ClamAV weiter (Dienst `clamd` im Cluster, Übergabe über dessen Netzwerkprotokoll). Die Datei liegt dabei nie auf der Platte des Workers.
4. Ergebnis:
   - *Unauffällig:* Status „freigegeben“. Bei Bildern erzeugt ein weiterer Job das Vorschaubild; erst jetzt, weil auch Bilddekoder eine Angriffsfläche sind. Avatar und Icon eines Space gehen diesen Weg nicht; sie liest `api` selbst, mit engeren Grenzen (unten).
   - *Fund:* Der Status wird „blockiert“. Die hochladende Person bekommt einen Hinweis, das Audit-Protokoll einen Eintrag. Das Objekt bleibt, für niemanden erreichbar, bis die Datei gelöscht ist (Vorschlag, M5; unten).
   - *Prüfung nicht möglich* (Scanner nicht erreichbar, Zeitüberschreitung): Der Job wiederholt sich mit wachsendem Abstand. Solange bleibt die Datei gesperrt; nach der letzten Wiederholung gibt es einen Alarm.
   - *Nicht prüfbar* (verschlüsseltes Archiv): freigegeben mit dem sichtbaren Hinweis „nicht geprüft“ und ohne Vorschaubild.
5. Jeder Statuswechsel geht als Event an die Clients der Konversation; die Anzeige wechselt ohne Neuladen.

**Die Sperre.** Der Objektspeicher ist nie öffentlich. Eine Download-URL stellt ausschließlich `api` aus, und zwar nur für Dateien mit Status „freigegeben“ und nur nach Rechteprüfung. Eine ungeprüfte Datei ist deshalb für niemanden erreichbar, auch nicht für die hochladende Person. Die Nachricht selbst lässt sich sofort senden; der Anhang erscheint bei allen als „wird geprüft“, bei kleinen Dateien für ein bis zwei Sekunden.

**Betrieb des Scanners.**

- `clamd` läuft als eigenes Deployment mit mehreren Replikaten hinter einem Service und skaliert nach CPU. Er lädt alle Signaturen in den Arbeitsspeicher und braucht je Instanz 2 bis 4 GB.
- Signaturen aktualisiert `freshclam` im selben Pod mehrmals täglich; eine Instanz mit Signaturen älter als zwei Tage meldet sich nicht mehr bereit.
- Die Größengrenzen von `clamd` sind auf die maximale Dateigröße von 100 MB abgestimmt.
- Nur `worker` darf `clamd` erreichen (NetworkPolicy); `clamd` selbst erreicht nur die Signatur-Server.

Im Einzelnen (Vorschlag, M5):

- *Verfügbarkeit.* Die Pods verteilen sich über die Knoten, und ein PodDisruptionBudget lässt bei mehr als einem Pod nur einen zugleich gehen: Jeder neue lädt erst Signaturen.
- *Zugleich.* Eine Instanz prüft vier Dateien zugleich (`MaxThreads`), so viele, wie ein Pod von `worker` reicht. Weitere Datenströme nimmt `clamd` an und legt sie in ein flüchtiges Verzeichnis, bis ein Thread frei ist; dorthin entpackt jeder Thread auch Archive. Weil der Service jeden Scan zu jeder Instanz schicken kann, fasst das Verzeichnis die Datenströme aller Scans der höchsten Zahl von `worker`-Pods (6 × 4 × 101 MiB) und was vier Threads entpacken (4 × 400 MiB): 5 GiB (`clamav.tmpSize`). Läuft es über, beendet Kubernetes den Pod, und `worker` versucht dessen Scans erneut.

- *Image.* Das offizielle Image von ClamAV auf Debian (`clamav/clamav-debian`, 1.5) für `clamd` und `freshclam`, ohne eigenen Bau; das auf Alpine gibt es nur für amd64. Es bringt Signaturen vom Tag seines Baus mit; ein Init-Container legt sie als Anfang ins gemeinsame Verzeichnis, `freshclam` holt danach alle zwei Stunden neue (`Checks 12`), und `clamd` lädt sie, ohne Anfragen warten zu lassen (`ConcurrentDatabaseReload`). Die Signaturen liegen in einem flüchtigen Verzeichnis des Pods: Ein neuer Pod beginnt mit denen des Image und ist bereit, sobald sie jünger als zwei Tage sind.
- *Bereit.* `clamd` gilt als bereit, wenn es auf `PING` antwortet und die tägliche Signaturdatei (`daily.cvd` oder `daily.cld`) höchstens zwei Tage alt ist. Alle Signaturen zu laden dauert eine halbe Minute und belegt etwa 1 GB; während neue geladen werden, hält `clamd` kurz beide Stände. Der Pod hat für den Start bis zu fünf Minuten.
- *Grenzen.* `clamd` nimmt bis 101 MiB je Datenstrom an (`StreamMaxLength`, eine Datei hat höchstens 100 MiB) und prüft aus einem Archiv bis 400 MiB (`MaxScanSize`). Was darüber hinausgeht oder verschlüsselt ist, meldet es (`AlertExceedsMax`, `AlertEncrypted`), statt es unauffällig zu nennen.
- *Signaturen der Tests.* Lokal und in den Tests kennt `clamd` nur die Signatur der Testdatei EICAR (`clamav.signatures=test`): Es braucht dann einige Dutzend Megabyte statt mehrerer Gigabyte und ist in Sekunden bereit. Die Signaturen von ClamAV (`official`) sind die Vorgabe.
- *Außerhalb des Charts.* Mit `clamav.enabled=false` nennt `clamav.external.address` einen `clamd`, den der Betrieb selbst bereitstellt; ist auch diese leer, läuft `worker` ohne Scanner (oben).

**Was der Scan leistet und was nicht.** ClamAV erkennt bekannte Schadsoftware. Das ist Grundhygiene gegenüber den Empfängern, kein Schutz vor gezielten oder neuen Angriffen. Die Anwendung selbst schützt nicht der Scan, sondern die Auslieferung: Dateien kommen von einem anderen Hostnamen, außer bei unbedenklichen Bildformaten immer als Download und mit festem Inhaltstyp (4.2).

**Zeitpunkt.** Status, Sperre und Job gehören von Anfang an zum Upload (M4); bis ClamAV angeschlossen war, gab der Prüf-Job jede Datei frei. Der Scanner kam mit M5, vor dem ersten zahlenden Kunden, ohne das Datenmodell zu ändern.

**Der Scan im Einzelnen** (Vorschlag, M5).

- *Protokoll.* `worker` spricht `clamd` über TCP an (`zINSTREAM`): Die Datei geht in Stücken von 64 KiB vom Objektspeicher durch den Pod zu `clamd`, ohne Platte und ohne je ganz im Arbeitsspeicher zu liegen. Das Protokoll sind eine Handvoll Zeilen mit der Standardbibliothek; eine Bibliothek dafür gibt es nicht (6). Die Adresse nennt `NACHO_CLAMD_ADDRESS`.
- *Urteil.* `clamd` antwortet mit „OK“ oder dem Namen dessen, was es gefunden hat. Zwei Arten von Namen sind keine Schadsoftware, sondern sagen, dass `clamd` nicht hineinsehen konnte: `Heuristics.Encrypted.*` (ein verschlüsseltes Archiv) und `Heuristics.Limits.Exceeded.*` (ein Archiv, das entpackt mehr enthält, als `clamd` prüft). Beides meldet es nur, weil es so eingestellt ist; sonst nennte es solche Dateien unauffällig. Sie gelten als nicht prüfbar, alles andere als Fund. Links in E-Mails und HTML, deren Text ein anderes Ziel nennt als der Link, prüft `clamd` nicht (`PhishingScanURLs no`): Das trifft harmlose Newsletter, und Phishing ist kein Schadcode in der Datei; die Signaturen für Phishing bleiben. Was keines davon ist, eine Fehlermeldung oder ein abgebrochener Datenstrom, ist kein Urteil: Der Job versucht es erneut. Abgebrochen ist der Datenstrom auch, wenn `clamd` weniger Bytes bekam, als die Datei beim Bestätigen hatte, ohne dass der Objektspeicher einen Fehler meldete. Hat `clamd` in einem abgebrochenen Datenstrom schon etwas gefunden, gilt der Fund.
- *Fund.* In einer Transaktion: der Status, der Eintrag im Audit-Protokoll (`file.blocked`, mit dem Namen der Signatur, ohne handelnde Person) und das Event an die hochladende Person (5.8). Das Objekt bleibt, wie es ist: Download-Adressen gibt es nur für freigegebene Dateien, also für dieses nie mehr. Es geht wie jedes andere 30 Tage, nachdem die Datei gelöscht ist: mit ihrer Nachricht, ihrem Channel oder ihrem Space, oder weil die Person sie vom Eingabefeld nimmt oder der Server sie nach einem Tag zurücknimmt (3.11). So gilt auch hier, dass ein Objekt nie sofort endgültig verschwindet: Eine wiederhergestellte Datenbank findet es (7.4), und einen Fehlalarm kann der Betrieb beheben. Bis dahin zählt die Datei zum Kontingent. An eine Nachricht hängen lässt sie sich nicht mehr, auch nicht aus einem Tab, der das Event verpasst hat (`invalid_request` an `attachments`).
- *Ohne Scanner.* Ist keine Adresse eingetragen, gibt `worker` jede Datei als „nicht geprüft“ frei und sagt das beim Start im Log. Das ist für Umgebungen ohne ClamAV gedacht; der Chart bringt ihn in der Vorgabe mit (7.1).
- *Metrik.* `nacho_file_scans_total` zählt je Pod die Antworten von `clamd` nach Ergebnis: `clean`, `infected`, `unscannable` und `error`, wenn es kein Urteil gab.

**Ablage.** Objekte liegen unter einem Präfix je Space, jedes unter einem zufälligen Namen. Ein Objekt wird nie überschrieben und erst 30 Tage nach dem Löschen endgültig entfernt (7.4).

**Im Einzelnen** (Vorschlag, M4).

| Schritt | Route |
|---|---|
| Anmelden | `POST /api/v1/spaces/{spaceId}/conversations/{conversationId}/files` mit Name und Größe; `201` mit der Datei und dem Ziel des Uploads (Adresse, Header, Ablauf) |
| Hochladen | `PUT` an die signierte Adresse im Objektspeicher, mit genau den genannten Headern |
| Bestätigen | `PUT /api/v1/spaces/{spaceId}/files/{fileId}/completion`; `409 upload_incomplete`, wenn das Objekt fehlt oder eine andere Größe hat oder die Anmeldung älter als eine Stunde und damit verfallen ist. Wiederholt ändert es nichts |
| Senden | `attachments` (Liste von Datei-IDs) an der Nachricht oder Antwort |
| Zurücknehmen | `DELETE /api/v1/spaces/{spaceId}/files/{fileId}`, nur vor dem Senden und nur durch die hochladende Person |
| Stand | `GET /api/v1/spaces/{spaceId}/files/{fileId}`; an einer gesendeten Datei steht er auch in der Nachricht |
| Abrufen | `GET /api/v1/spaces/{spaceId}/files/{fileId}/content`, mit `variant=thumbnail` das Vorschaubild; `303` auf eine signierte Adresse im Objektspeicher, `409 file_not_released` vor der Freigabe |

- *Signierte Adressen.* Der Server rechnet die Signatur von S3 (Version 4, in der Abfrage der Adresse) selbst: ein gutes Hundert Zeilen mit der Standardbibliothek, geprüft gegen das Beispiel aus der Dokumentation von S3 und gegen RustFS. Ein SDK brächte für diese eine Rechnung und eine Handvoll Aufrufe (Objekt lesen, schreiben, löschen, auflisten) dutzende Pakete mit. Auch die eigenen Aufrufe von `api` und `worker` gehen über signierte Adressen. Den Bucket adressiert der Server über den Pfad (`https://host/bucket/objekt`).
- *Upload.* Die Adresse gilt 15 Minuten und für genau ein `PUT`. Die angemeldete Größe und ein fester Inhaltstyp (`application/octet-stream`) sind Teil der Signatur: Der Objektspeicher lehnt einen Körper anderer Größe ab, und niemand lädt unter dieser Adresse etwas hoch, das ein Browser als Seite läse. Was der Browser über den Typ der Datei weiß, erfährt der Server nicht und braucht es nicht. Ebenfalls Teil der Signatur ist die Bedingung `If-None-Match: *` (Vorschlag, M4): Der Objektspeicher nimmt das `PUT` nur an, solange unter dem Schlüssel nichts liegt, und antwortet sonst mit `412`; ohne den Header passt die Signatur nicht. So überschreibt niemand eine bestätigte und freigegebene Datei mit anderen Bytes derselben Größe, auch nicht mit derselben Adresse innerhalb ihrer 15 Minuten. Der Client schickt den Header mit, weil er unter den genannten steht.
- *Download.* Die Route prüft Session, Mitgliedschaft, Lesbarkeit der Konversation und den Status und antwortet erst dann mit der Weiterleitung. So bleibt die Adresse einer Datei in Nachrichten stabil, `<img>` kommt ohne eigenes Skript aus, und eine signierte Adresse steht nie in einer gespeicherten Nachricht. Die Signatur rundet ihren Beginn auf Viertelstunden und gilt 30 Minuten: Wer dieselbe Datei kurz darauf wieder braucht, bekommt dieselbe Adresse, und der Browser nimmt sie aus seinem Speicher. Die Weiterleitung selbst darf er fünf Minuten behalten. Wer aus einer Konversation entfernt wird, kommt also noch höchstens eine halbe Stunde an eine Datei, deren Adresse er schon hat.
- *Auslieferung.* Die Signatur legt fest, wie der Objektspeicher antwortet: PNG, JPEG, GIF und WebP mit ihrem Typ und zur Anzeige, alles andere als `application/octet-stream` mit `Content-Disposition: attachment` und dem Namen der Datei. Vorschaubilder hat der Server selbst erzeugt; sie sind JPEG oder, mit durchsichtigen Stellen, PNG.
- *Kontingent.* Anmeldungen eines Space laufen nacheinander (eine Sperre der Transaktion je Space), damit zwei zugleich nicht jede für sich noch Platz sehen.
- *CORS.* Der Browser lädt von der Origin der Anwendung in den Objektspeicher. Für den Speicher des Charts trägt `api` beim Start die erlaubten Origins am Bucket ein (`PUT`, Header `content-type` und `if-none-match`), aus derselben Funktion wie für CSRF und WebSocket (5.13), und legt den Bucket an, wenn er fehlt. `api` startet und bedient auch ohne Objektspeicher; bis die Einrichtung einmal gelungen ist, scheitern nur Uploads. Bei einem fremden S3-Dienst richtet der Betrieb beides ein (7.1). Lokal steht eine zweite Origin am Bucket (`objectStore.extraUploadOrigins`): die des Vite-Servers aus `task web`, der den Client unter einem eigenen Port ausliefert. An der CSRF-Prüfung ändert sie nichts.
- *Content Security Policy.* Die Origin des Objektspeichers steht in `img-src` und `connect-src` des Dokuments, sonst nirgends.
- *Grenzen des Stands.* Ein mehrteiliger Upload ist nicht vorgesehen: 100 MiB gehen in einem `PUT`.

**Bilder von Accounts und Spaces** (Vorschlag, M4). Avatar und Icon eines Space sind keine Dateien im Sinne dieses Abschnitts: Sie gehören zu keiner Nachricht, zählen nicht zum Kontingent und liegen nicht im Objektspeicher.

| Schritt | Route |
|---|---|
| Setzen | `PUT /api/v1/account/avatar` beziehungsweise `PUT /api/v1/spaces/{spaceId}/icon` mit den Bytes des Bildes (`application/octet-stream`); `200` mit Profil beziehungsweise Space |
| Entfernen | `DELETE` an dieselbe Adresse; `200` mit Profil beziehungsweise Space. Ohne Bild ändert es nichts |
| Abrufen | `GET` an dieselbe Adresse, für andere Mitglieder `GET /api/v1/spaces/{spaceId}/members/{memberId}/avatar`. Die Adressen, mit denen der Client sie abruft, stehen als `avatarUrl` und `iconUrl` an Profil, Mitglied und Space |

- *Im Browser.* Der Client schneidet das gewählte Bild mittig quadratisch zu, verkleinert es auf höchstens 256 Pixel und schickt es als JPEG oder, mit durchsichtigen Stellen, als PNG. Was der Browser als Bild lesen kann, wird so zu einem, das der Server annimmt; ein Werkzeug zum Zuschneiden gibt es nicht.
- *Auf dem Server.* `api` nimmt höchstens 512 KiB an, nur PNG und JPEG (am Inhalt erkannt) und je Seite höchstens 1024 Pixel, und schreibt das Bild neu: mittig quadratisch, höchstens 256 Pixel, in der Ausrichtung, die eine Kamera vermerkt hat, als JPEG oder PNG. Gespeichert wird nur das Ergebnis, nie die geschickten Bytes. Das geschieht in der Anfrage statt in einem Job: Bei dieser Größe dauert es Millisekunden, und das Bild steht sofort fest. Die Grenze von 1024 Pixeln prüft der Server am Kopf des Bildes, bevor er es entpackt; ein Bild hält so höchstens um die 20 Megabyte im Arbeitsspeicher (bei 16 Bit je Kanal oder als progressives JPEG, sonst weniger).
- *In der Datenbank.* Ein Bild hat nach dem Umrechnen wenige bis einige Dutzend Kilobyte. Es liegt in PostgreSQL (`account_avatars`, `space_icons`): Es ändert sich in derselben Transaktion wie Profil oder Space, steht in jeder Sicherung der Datenbank und braucht weder Aufbewahrung noch Aufräumen im Objektspeicher. Ein neues Bild ersetzt das alte, das danach nur noch in der Sicherung der Datenbank steht (7.4). Das Icon eines Space ist durch Row-Level Security geschützt wie alles im Space.
- *Auslieferung.* `api` liefert das Bild nach der Rechteprüfung selbst aus: den eigenen Avatar jedem angemeldeten Account, den eines Mitglieds und das Icon nur Mitgliedern des Space, das Icon auch für einen gelöschten Space seinen Ownern. Jede Antwort der API trägt `X-Content-Type-Options: nosniff` und eine eigene Content Security Policy (`default-src 'none'`, `sandbox`); das Bild hat seinen festen Typ. Die Adresse nennt mit `v` die Kennung des Bildes: Passt sie, darf der Browser es ein Jahr behalten (`private, immutable`); sonst fragt er jedes Mal nach. Ein neues Bild bekommt eine neue Kennung und damit eine neue Adresse.
- *Version und Events.* Ein neues Bild ändert die Version von Profil oder Space nicht: Ein offenes Formular gerät dadurch nicht in Konflikt. Ein neues Icon meldet `space.changed` und steht im Audit-Protokoll als Änderung des Space; ein neuer Avatar meldet wie ein neuer Name nichts (5.8).

### 5.11 Suche

In v1 PostgreSQL-Volltextsuche mit einem Index auf den Nachrichten. Die Suchsprache (Wortstämme für Deutsch oder Englisch) ist je Space einstellbar. OpenSearch, in Storelogix im Einsatz, kommt erst dazu, wenn Trefferqualität oder Datenmenge es verlangen.

Im Einzelnen (Vorschlag, M4):

- **Index.** `message_search` hält je Nachricht einen `tsvector` mit einem GIN-Index darüber. Er steht in einer eigenen Tabelle, nicht als Spalte in `messages`: Der Verlauf liest die Zeilen der Nachrichten ganz, und der Vektor ginge bei jedem Lesen mit. Die Tabelle ist zugleich die Naht für später: Was sie füllt und was sie fragt, sind zwei Abfragen, die ein anderer Suchdienst ersetzen kann.
- **Schreiben.** `api` schreibt den Eintrag in der Transaktion, die eine Nachricht speichert oder ihren Text ändert, und entfernt ihn, wenn sie gelöscht wird. Suchbar ist eine Nachricht damit, sobald sie gesendet ist, ohne Job dazwischen. Indexiert wird der Text ohne die Kennungen von Mentions (sie wären Wörter aus Ziffern und Buchstaben, die niemand sucht), dazu die Namen der Dateien, als Ganzes und an ihren Trennzeichen zerlegt.
- **Sprache.** Eine Funktion des Schemas (`nacho_search_config`) übersetzt die Suchsprache in die Konfiguration von PostgreSQL (`german`, `english`); Index und Anfrage nehmen beide sie. Beide Konfigurationen bringt PostgreSQL mit, eine Erweiterung braucht es nicht. Der deutsche Stemmer behandelt Umlaute wie ihre Grundvokale und ß wie ss: „Bücher“ findet sich unter „Buch“, und „Maße“ und „Masse“ sind für ihn dasselbe Wort.
- **Anfrage.** Den Text der Anfrage liest `websearch_to_tsquery`: Die Funktion nimmt jede Eingabe an und meldet nie einen Syntaxfehler. Der Text ist immer ein Parameter der Abfrage (4.2).
- **Rechte.** Die Abfrage verbindet den Index mit den Konversationen des suchenden Mitglieds; Row-Level Security begrenzt sie zusätzlich auf den Space (5.5). Ein Filter auf eine Konversation prüft vorher, was auch das Lesen prüft.
- **Reihenfolge.** Treffer stehen nach der ID der Nachricht absteigend; sie ist zeitlich sortierbar (5.6) und zugleich der Cursor. Eine Rangfolge nach Güte gibt es nicht (3.12).
- **Hervorhebung.** Welche Wörter gepasst haben, sagt `ts_headline` über den ganzen Text; der Server gibt nur diese Wörter weiter, nicht den markierten Text: Der Client stellt die Nachricht dar wie im Verlauf und hebt die Wörter in seiner Darstellung hervor. Gerechnet wird das nur für die Treffer einer Seite.
- **Bestand und Rollout.** `messages.search_indexed` sagt, ob eine Nachricht im Index steht; ein Teilindex hält, was aussteht, und ist danach leer. `search_sweep` trägt nach, was fehlt (5.9).
- **Grenzen, bewusst.** Der GIN-Index liegt über allen Spaces; die Abfrage engt erst danach auf den Space ein. Ein Wort, das in sehr vielen Spaces häufig ist, kostet deshalb mehr als nötig. Den Space in den Index zu nehmen, verlangte die Erweiterung `btree_gin`; ob das, eine Partitionierung nach Space oder OpenSearch nötig wird, zeigt erst eine Datenmenge, wie sie die Lasttests (4.1) nicht haben. Präfixsuche, Toleranz für Tippfehler und das Zerlegen zusammengesetzter Wörter leistet die Volltextsuche von PostgreSQL nicht ohne Weiteres; sie sind Gründe für den späteren Wechsel, nicht für v1.

### 5.12 Web-Client

Vorbild ist `apps/frontend` aus `storelogix-v2-poc`. Die vollständigen Regeln stehen in [`apps/web/AGENTS.md`](../apps/web/AGENTS.md).

**Übernommen:**

| Baustein | Einsatz im Chat |
|---|---|
| React 19, TypeScript strict, Tailwind 4, shadcn-Bausteine, lucide, sonner, motion | unverändert |
| TanStack Query | Alle Serverdaten; Events der WebSocket-Verbindung schreiben an einer einzigen Stelle in denselben Cache |
| `openapi-typescript`, `openapi-fetch`, `openapi-react-query` | Ein API-Client, generierte Typen, `api:check` in der CI |
| Fehlerkatalog `ERROR_POLICIES` mit Codes aus der API-Beschreibung | unverändert |
| TanStack Hotkeys mit zentraler Liste und anpassbaren Kürzeln | unverändert; ein Chat lebt von Tastenkürzeln |
| zustand | Flüchtiger Zustand: Tipp-Anzeige, Presence, Verbindungsstatus, Nachrichten auf dem Weg zum Server. Entwürfe liegen im Speicher des Browsers, nicht hier |
| cmdk | Schnellwechsler und Auswahl der Slash-Commands |
| react-markdown mit remark-gfm, shiki bei Bedarf nachgeladen | Darstellung der Nachrichten. `unified` und `remark-parse`, der Parser darunter, sind seit M3 auch direkt eingebunden (Vorschlag), in der Version, die react-markdown mitbringt: Wo in einem Text Code steht, fragt der Client denselben Parser (Eingabefeld, unten). Im Bundle kommt dadurch nichts dazu |
| react-resizable-panels | Seitenleiste und Thread-Spalte |
| Biome, Playwright, Unit-Tests mit `node --test` | unverändert |
| Laufzeitkonfiguration im HTML statt Build-Variablen; ein Image für jede Umgebung | unverändert, `api` rendert sie in `index.html` |
| CSP mit Nonce je Dokument | unverändert, die Nonce setzt `api`. Zwei Bibliotheken fügen von sich aus `<style>` ohne Nonce ein, was die CSP ablehnt: Bei `sonner` streicht ein Schritt im Build den Aufruf, und das CSS kommt als Datei; die Bausteine von `radix-ui` bekommen die Nonce des Dokuments über `__webpack_nonce__`, das sie dafür vorsehen. Ein Browser-Test schlägt bei jedem Verstoß gegen die CSP fehl |
| Automatisches Neuladen bei neuer Version, nur im Leerlauf | unverändert; zusätzlich meldet die WebSocket-Verbindung den Build. Dateien am Eingabefeld halten es nur auf, solange es das Eingabefeld noch gibt: Ist die Konversation archiviert oder gelöscht oder gehört die Person ihr nicht mehr an, verwirft der Client sie (Vorschlag, M4) |
| Design-System über Rollen und Tokens mit Prüfskript | Mechanik übernommen, eigenes Erscheinungsbild |

**Neu dazu:** TanStack Router für Routen und typisierte Suchparameter; TanStack Virtual für den Verlauf, der Tausende Nachrichten halten muss; `emojibase-data` (Vorschlag, M3) für die Emoji-Auswahl und das Stichwort hinter `:`. Es liefert Namen und Suchbegriffe je Sprache als reine Daten, ohne eigene Oberfläche und ohne Bilder; die Auswahl selbst ist aus den vorhandenen Bausteinen gebaut. Eine fertige Emoji-Auswahl brächte eigenes Styling an der CSP und am Design-System vorbei.

**Abweichung: Vite statt Next.js.** In Storelogix ist der Next.js-Server ein eigenes Backend: Er meldet an, hält Sessions, speichert Einstellungen und rendert jede Seite mit ihren Daten. Für den Chat übernehme ich das nicht:

- Diese Aufgaben hat hier bereits die Go-Rolle `api`. Ein Next.js-Server davor wäre eine zweite Stelle für Sessions und eine weitere Schicht, die betrieben und skaliert werden muss.
- Ein Chat ist eine einzige langlebige Seite. Der Server würde sie einmal je Sitzung rendern; danach kommt alles über die WebSocket-Verbindung. Schon in Storelogix sind knapp zwei Drittel der Komponenten Client-Komponenten, im Chat wären es fast alle.
- Ein statisch gebauter Client lässt sich später in eine Desktop-Hülle packen. Ein Client, der seinen Server braucht, nicht.

Der Preis: Der erste Bildaufbau kommt nicht fertig vom Server. Stattdessen lädt der Client beim Start in einem Aufruf alles, was die Oberfläche zuerst braucht (Account, Spaces mit Zählern, Konversationen des aktiven Space).

**Entfällt mit Next.js:** `proxy.ts`, `lib/server/`, eigene API-Routen, Drizzle, `server-only`, das Access-Token im Browser. Einstellungen der Benutzer:in liegen weiterhin in PostgreSQL, laufen aber über die normale API.

**Abweichung: zwei Sprachen.** Storelogix ist einsprachig mit festen deutschen Texten. Hier stehen Texte in typisierten Katalogen je Sprache; Zahlen, Datum und Mehrzahl formatiert `Intl` des Browsers, ohne zusätzliche Bibliothek.

**Design-System.** Nacho bekommt ein eigenes Erscheinungsbild mit derselben Mechanik wie Storelogix: semantische Farb-Tokens, feste Schriftrollen und Abstandsskala in `DESIGN.md`, ein Prüfskript im Lint. Abweichung: keine eigene Registry. In Storelogix hält die Registry zwei Frontends gleich; Nacho hat eines. Die Bausteine kommen aus shadcn und gehören danach dem Repository. Mit einem zweiten Frontend (Admin-Konsole, Desktop-Client) ziehen Theme und Bausteine in eine Registry um.

**Eingabefeld.** Ein Textfeld mit Markdown und Auswahllisten für `@`, `#`, `/` und Emoji. Ein Editor mit formatierter Eingabe lässt sich später an derselben Stelle einsetzen.

**Interaktion** (Vorschlag, M3).

- Im Eingabefeld stehen Namen, im gespeicherten Text Kennungen (3.9). Zu jedem Namen, den jemand aus einer Auswahlliste einsetzt, merkt sich der Client die Kennung dahinter und ersetzt beim Senden jeden dieser Namen, der noch im Text steht. Ein Name, der nur getippt wurde, erwähnt niemanden. Unter einem Namen gilt, wer zuletzt gewählt wurde: Wer einen Namen löscht und eine andere Person gleichen Namens wählt, meint die zweite. Die Auswahl bleibt gemerkt, bis der Text hinausgeht oder das Feld leer ist: Wer einen Namen ausschneidet und an anderer Stelle einfügt, erwähnt weiter. In Code wandelt der Client nicht um (3.9). Was Code ist, entscheidet derselbe Parser, der die Nachricht darstellt, mit derselben Syntax: Codeblöcke zwischen Zäunen, Code zwischen Backticks in der Zeile und was nur seine Einrückung zu Code macht, je so, wie es in Zitaten und Listenpunkten gilt. Eine eigene Deutung von Zäunen und Backticks gibt es im Client nicht; die erste Fassung hatte eine und urteilte in Listenpunkten anders als die Darstellung. In einem Text, der sich nicht darstellen lässt (3.7) oder mehr als doppelt so lang ist, wie eine Nachricht sein darf, ist nichts Code. Gelesen wird ein Text erst, wenn darin etwas steht, das zur Kennung würde: Das Feld fragt bei jedem Tastendruck. `@channel` und `@here` werden zur Kennung, wenn die Person sie hier verwenden darf, und bleiben sonst Text, statt den Server die Nachricht ablehnen zu lassen. Beim Bearbeiten stehen wieder die Namen im Feld.
- Die Auswahllisten für Mitglieder und für weitere Channels fragen den Server je Eingabe (3.15); Commands liefert er einmal je Space, Emoji kommen aus den Daten der Sprache. Solange die Antwort zu einer Eingabe aussteht, zeigt die Liste von den vorigen Treffern nur, was noch passt: Sonst setzte Enter einen Namen ein, der mit dem Getippten nichts zu tun hat. Enter und Tab setzen den gewählten Eintrag ein; ein Command, der schon ganz dasteht, läuft mit Enter. Solange eine Eingabemethode (IME) ein Zeichen zusammensetzt, gehören ihr alle Tasten: Das Feld sendet nicht, und die Liste wählt nicht. Scheitert die Abfrage einer Auswahlliste, zeigt sie, was sie hat, und meldet nichts: Sie ist eine Hilfe beim Schreiben, und der Text geht auch ohne sie hinaus.
- Ein Text, der mit `/` beginnt, geht als Command an den Server, einer mit `//` als Nachricht mit einem `/` am Anfang (3.10). Lehnt der Server einen Command ab, bleibt der Text im Feld; geht er danach unverändert noch einmal hinaus, trägt er dieselbe ID, sodass eine Nachricht, die doch angekommen war, nicht doppelt entsteht. Wer den Text dazwischen ändert, meint einen neuen Command, auch wenn er am Ende wieder so lautet: Sonst verschluckte der Server einen späteren Command als Wiederholung des alten. Einem Command, der keine Mentions kennt, schickt der Client den Text des Feldes unverändert (3.10). Antworten, die nur die Person selbst sieht (`/help`, `/who`), stehen über dem Feld und nirgends sonst.
- Tipp-Anzeige und Presence sind flüchtig und stehen nicht bei den Serverdaten. Der Client meldet über die Verbindung, welche Konversation er zeigt, dass jemand tippt (alle drei Sekunden, und sofort, wenn das Feld leer wird) und welche Mitglieder gerade zu sehen sind; nur zu ihnen bekommt er den Status. Dabei bleibt er weit unter der Grenze der Verbindung (5.8): Die gezeigte Konversation meldet er gebündelt, höchstens viermal je Sekunde und nur, wenn der Server einen anderen Stand kennt (wer mit gehaltenem Kürzel durch die Seitenleiste läuft, meldet die Konversation, bei der er ankommt); die Liste der gezeigten Mitglieder geht höchstens einmal je Sekunde hinaus. Nach dem Verbinden sendet er Aktivität, Konversation und Liste sofort. Nach `conversations.changed`, `memberships.changed` und `resync` meldet er die gezeigte Konversation erneut: Vor dem Beitritt konnte der Server sie nicht annehmen.
- Syntaxhervorhebung: `shiki` mit seiner Regex-Engine in JavaScript, weil WebAssembly eine Ausnahme in der CSP bräuchte, und mit einem Theme aus CSS-Variablen, sodass die Farben dem hellen und dem dunklen Schema folgen. Geladen wird mit dem ersten sichtbaren Codeblock, der eine Sprache nennt; jede der 40 unterstützten Sprachen ist eine eigene Datei. Die Farben setzt der Client als Stil am Element über das CSSOM, was die CSP ohne `unsafe-inline` erlaubt. Fett und kursiv setzt die Hervorhebung nicht.
- Die Emoji-Daten einer Sprache (rund 800 kB) lädt erst, wer die Auswahl öffnet oder ein Stichwort tippt. Varianten in Hauttönen bietet die Auswahl nicht an.
- Verschwindet das Element mit dem Fokus, fällt er nicht an den Anfang des Dokuments (Vorschlag, M5). In den Listen der Mitglieder, Einladungen und Threads und in der Trefferliste der Suche geht er an dieselbe Schaltfläche der Zeile, die jetzt dort steht, nach der letzten Zeile an die Liste selbst. Weicht eine Fehleransicht beim neuen Versuch der Ladeanzeige, hält der Bereich den Fokus und gibt ihn an „Erneut versuchen“ zurück oder an das erste bedienbare Element dessen, was geladen ist. Wer den Fokus inzwischen woanders hat, behält ihn.
- Ein Dialog, ein Menü (Konto, eigener Status, Aktionen einer Nachricht) und ein Popover, das den Fokus nimmt (Emoji-Auswahl), öffnen je einen eigenen Geltungsbereich für Tastenkürzel: Solange sie offen sind, ruhen die der Seite. Die Auswahlliste am Eingabefeld läuft nur mit und hält nichts auf. Das Kürzel, das einen Dialog geöffnet hat, schließt ihn. Die Listen von `cmdk` hören nur auf Pfeiltasten und Enter: Seine zweite Belegung (Strg mit J, K, N, P) ist abgeschaltet, weil sie die Kürzel der Anwendung abfinge.

**Start und Echtzeit** (Vorschlag, M2).

- Der Client lädt mit einem Aufruf (`GET /api/v1/bootstrap`) Account, Spaces, Zähler und die Konversationen des gezeigten Space und legt sie unter den Schlüsseln in den Cache, unter denen die Ansichten sie lesen.
- Die Echtzeit-Verbindung steht erst danach. Was zwischen der Antwort und dem ersten Event `hello` geschah, hätte der Client verpasst; deshalb lädt er nach dem ersten `hello` denselben Aufruf einmal im Hintergrund nach. Das kostet je Seitenstart einen zweiten Aufruf und verzögert den ersten Bildaufbau nicht. Die Verbindung zuerst aufzubauen und dann zu laden, wäre ein Aufruf weniger, ließe die Oberfläche aber auf den Verbindungsaufbau warten.
- Events schreibt eine einzige Stelle in den Cache; die Antworten eigener Aufrufe laufen durch denselben Code, weil Antwort und Event in beliebiger Reihenfolge eintreffen. Eine Nachricht kommt nur in den Verlauf, wenn sie lückenlos an das Geladene anschließt; sonst lädt der Verlauf neu.
- Nach jeder Unterbrechung der Verbindung und bei `resync` verwirft der Client, was gerade niemand zeigt, und lädt alles Sichtbare neu. Ausgenommen ist, was der Browser selbst errechnet oder aus dem Build lädt (Syntaxhervorhebung, Emoji-Daten).
- Der Stand eines Threads (Lesestand, ob man folgt), den gerade niemand zeigt, fällt mit `threads.changed` weg, statt beim nächsten Öffnen kurz als der aktuelle zu gelten: Aus ihm entstünde der Trenner „Neu“ an der falschen Stelle oder gar nicht (Vorschlag, M3).
- Bei `conversations.changed` lädt die Liste des Space neu und danach jeder gezeigte Verlauf einer Konversation, die sie führt: Er kann geladen haben, bevor die Verbindung der Konversation folgte. Zeigt die Liste gerade niemand, fällt sie weg und lädt frisch, wenn der Space wieder erscheint; die Verläufe des Space gelten als veraltet und laden beim nächsten Zeigen. Das gilt auch für einen Abruf, der in diesem Augenblick noch unterwegs ist: Nach ihm gilt die Abfrage als veraltet.
- Eine Antwort, die älter ist als das, was der Cache seit ihrem Abruf erfahren hat, überschreibt es nicht: Der Client merkt sich den Stand vor dem Abruf, und was während eines Abrufs eintrifft, lässt die Abfrage danach als veraltet gelten. Trifft etwas ein, wo noch nichts liegt (eine Bearbeitung zu einem Verlauf, der gerade zum ersten Mal lädt), vermerkt der Cache das neben der Abfrage; das ist die einzige Stelle, an der der Client neben den Serverdaten etwas mitzählt (Vorschlag). Die Liste eines Space, den gerade niemand zeigt, schreibt er nicht fort, sondern verwirft sie; der Zähler dieses Space zählt neue Nachrichten selbst mit und wird neu geholt, wenn dort etwas geschieht, das sich nicht nachrechnen lässt (die eigene Antwort von einem anderen Gerät, ein geänderter oder gelöschter Channel). Seit M4 gilt das auch für jede Nachricht in einem Space, in dem das Mitglied Konversationen stumm gestellt hat (`mutedCount`, 5.7): Ohne die Liste weiß der Browser nicht, ob die Nachricht zählt, und fragt deshalb, gebündelt und höchstens einmal je Sekunde.
- Wird in der Liste eines Space eine Konversation stumm oder wieder laut, laden die Zähler neu, gleich ob die eigene Wahl, ein Event oder ein Abruf der Liste den neuen Stand bringt, und in jeder Reihenfolge: Gefolgte Threads einer stummen Konversation zählen am Space nicht, und das rechnet nur der Server. Der Client merkt sich dazu je Liste, welche Konversationen sie zuletzt stumm zeigte; das ist der vorige Stand, kein Zähler (Vorschlag, M4).
- Gesendet wird optimistisch: Die Nachricht steht sofort mit der ID des Clients im Verlauf, Nachrichten einer Konversation gehen nacheinander hinaus, und ein Fehlschlag bleibt mit „Erneut versuchen“ stehen. Der erneute Versuch trägt dieselbe ID, sodass keine zweite Nachricht entsteht, wenn der erste doch ankam.
- Entwürfe und die zuletzt geöffnete Konversation je Space liegen im Browser, je Account, und werden beim Abmelden gelöscht.

### 5.13 Vorbereitung für Subdomains und eigene Domains

v1 hat genau einen Hostnamen für die Anwendung und Pfade der Form `/s/<slug>/…`. Später soll ein Space unter `<slug>.nacho.example` oder einer eigenen Domain wie `chat.kunde.de` erreichbar sein können. Damit das ein Ausbau wird und kein Umbau, gilt ab v1:

1. **Der Slug ist ein DNS-Name** mit Liste reservierter Namen (3.2).
2. **Eine Stelle bestimmt den Space einer Anfrage.** Im Server und im Client gibt es je genau eine Funktion dafür. Heute liest sie den Pfad, später zusätzlich den Hostnamen.
3. **Niemand setzt URLs von Hand zusammen.** Der Server baut Links für E-Mails und Benachrichtigungen über eine einzige Funktion; der Client verlinkt nur über den Router. Wechselt ein Space seine Adresse, ändert sich eine Stelle.
4. **Die API kennt nur Space-IDs** (5.7) und bleibt von der Adresse unberührt.
5. **Das Session-Cookie gilt für genau einen Hostnamen**, nie für eine ganze Domain. Ein Cookie für `*.nacho.example` würde jedem Space das Cookie aller anderen ausliefern.
6. **Erlaubte Origins kommen aus einer Funktion**, nicht aus einer Konstante: für CSRF-Prüfung, WebSocket-Handshake und CORS des Objektspeichers (seit M4 trägt `api` sie am Bucket ein, 5.10). Heute liefert sie einen Wert.

Was später dazukommt, ohne dass v1 es behindert:

- Eine Tabelle, die Hostnamen Spaces zuordnet, mit Nachweis des Domain-Besitzes über einen DNS-Eintrag.
- Zertifikate: ein Wildcard-Zertifikat für Subdomains; für eigene Domains je Domain ein Zertifikat über cert-manager.
- Anmeldung auf fremden Hostnamen: Keycloak kennt weiterhin nur den Haupt-Hostnamen. Ein Space unter eigener Domain schickt den Browser zur Anmeldung dorthin und bekommt einen einmal gültigen, kurzlebigen Code zurück, den er gegen ein eigenes Session-Cookie tauscht. Die Tabelle `sessions` trägt das bereits: mehrere Cookies je Account sind schon heute der Normalfall (mehrere Geräte).
- Space-Wechsel zwischen Hostnamen ist dann ein Seitenwechsel statt eines Wechsels im Client. Die Zähler der anderen Spaces kommen weiter über die eine WebSocket-Verbindung.

**Worker für lange Texte** (Vorschlag, M5). Wie lange der Parser für einen Text braucht, lässt sich auf der Seite nicht begrenzen: Er läuft, bis er fertig ist. Texte über 1000 Zeichen liest deshalb ein Web Worker (`src/lib/markdown-worker.ts`), einer nach dem anderen; er misst die Zeit und meldet sie mit dem Ergebnis, und `src/lib/markdown-reader.ts` lässt nur gelten, was in 50 ms gelesen war (3.7). Antwortet er nach 250 ms nicht, beendet die Seite ihn, der Text steht als Text da, und ein neuer Worker liest den Rest. Lässt sich keiner starten, stehen alle langen Texte als Text da. Er ist Teil des Bundles und bekommt wie jedes Skript unter `assets/` die CSP `default-src 'none'`: Was er liest, kann nichts laden und nichts aufrufen. Benannte Zeichen (`&amp;`) löst micromark im Browser sonst über `document` auf, das es im Worker nicht gibt; der Build nimmt deshalb überall die Fassung von `decode-named-character-reference` mit eigener Tabelle (`vite.config.ts`), gut 10 KB mehr nach Kompression. Zusammenfassungen von Texten anderer (Liste der Threads) lesen einen langen Text nicht selbst und nehmen, was der Worker schon weiß.

**Service Worker** (Vorschlag, M4). Der Client hat einen Service Worker (`public/sw.js`), allein für Benachrichtigungen (3.14): Er zeigt sie nach einem Push und öffnet die Anwendung beim Klick. Er puffert nichts, beantwortet keinen Abruf der Seite und hält keine Anwendungsdaten; sein einziger Zustand ist, welche Benachrichtigungen dieses Gerät kennt und welchem Account das gehört: Kennungen und Zeitpunkte, nichts aus einer Nachricht (3.14). Er ist reines JavaScript ohne Build-Schritt und ohne Bibliothek, damit er sich unabhängig vom Bundle ändert und eine neue Fassung die alte sofort ablöst. `api` liefert ihn ohne Zwischenspeicherung und mit einer eigenen CSP aus, die ihm nur Aufrufe an die eigene Origin erlaubt. Die Seite spricht an einer Stelle mit ihm und mit den Benachrichtigungen des Browsers (`src/lib/browser-notifications.ts`).

## 6. Technologieauswahl

| Bereich | Wahl | Begründung |
|---|---|---|
| Backend | Go | Siehe 6.1 |
| Datenbankzugriff | SQL mit generiertem, typisiertem Go-Code (sqlc auf pgx) | Ausgeschriebene Abfragen passen zu Row-Level Security; kein ORM, das Filter versteckt |
| Web-Client | React, TypeScript, Vite, TanStack | Siehe 5.12 |
| Datenbank | PostgreSQL, betrieben mit CloudNativePG | Row-Level Security, Volltextsuche, Job-Warteschlange: ein System für alles Dauerhafte. Der Operator liefert Replikat, laufende Sicherung und Wiederherstellung auf einen Zeitpunkt (7.4) |
| Verteilung von Events, Presence | NATS | Für genau diese Aufgabe gebaut: Subjects mit Platzhaltern passen auf das Mandantenschema, und ein Cluster aus drei gleichberechtigten Knoten hat keinen Primärknoten als Engpass. Presence liegt im Schlüssel-Wert-Speicher von NATS (JetStream), nur im Arbeitsspeicher und auf allen Knoten; NATS braucht deshalb keine Volumes. JetStream dient allein dazu: Events bleiben einfaches Publish/Subscribe |
| Rate Limits | PostgreSQL, Arbeitsspeicher der Pods, Middleware von Traefik am Ingress | Kein eigener Speicher; siehe 5.7 |
| Jobs | River in PostgreSQL | Job und fachliche Änderung in einer Transaktion |
| Objektspeicher | S3-Schnittstelle, im Cluster RustFS | Wie lokal in Storelogix; für Produktion in M5 mit einem Ausfalltest geprüft, als Verbund aus vier Pods (10, Frage 2). Die Anwendung spricht ihn ohne SDK an (5.10) |
| Virenscan | ClamAV | Verbreiteter freier Scanner mit Netzwerkdienst |
| Identity Provider | Keycloak mit Theme und keycloak-config-cli | Wie in Storelogix, ohne SPI; siehe 5.3 |
| Routing | Ingress mit Traefik | Storelogix nutzt Ingress mit ingress-nginx, ein Branch dort stellt auf Traefik um; WebSockets ohne Sonderkonfiguration |
| Paketierung, Auslieferung | Helm-Chart unter `.infra/`, ArgoCD | Wie in Storelogix |
| Secrets | External Secrets mit OpenBao | Wie in Storelogix |
| Beobachtbarkeit | OpenTelemetry, Metriken, Alarmregeln, Dashboards | Der Stack selbst ist vorhanden (4.4) |
| Aufgaben | Taskfile (`task up`, `task check`) | Wie in Storelogix |

**Versionen**, festgelegt mit M0. Die exakten Stände stehen in `apps/server/go.mod`, den `package-lock.json`, `.infra/Chart.yaml`, `.infra/values.yaml` und `Taskfile.yml`.

| Baustein | Version |
|---|---|
| Go | 1.27 |
| Node, TypeScript | 22 ab 22.18 (die Unit-Tests laden TypeScript direkt), 5.9 (TypeScript 7 verträgt sich noch nicht mit `openapi-typescript`) |
| React, Vite, Tailwind CSS, Biome | 19, 8, 4, 2 |
| PostgreSQL, CloudNativePG | 18, 1.30 |
| NATS | 2.15 |
| Keycloak, keycloak-config-cli | 26.8, 6.6 |
| Traefik | 3.8 |
| RustFS | 1.0 |
| ClamAV | 1.5 (seit M5) |
| Plugin Barman Cloud, cert-manager, rclone | 0.16, 1.21, 1.71 (seit M5) |
| Prometheus, nur `promtool` | 3.16 (seit M5) |

**Bei der Umsetzung dazugekommen** und oben noch nicht genannt:

| Aufgabe | Werkzeug | Begründung |
|---|---|---|
| Go-Schnittstellen aus der API-Beschreibung | oapi-codegen | Erzeugt Server-Schnittstelle und Typen für `net/http` der Standardbibliothek; kein Web-Framework |
| Migrationen des Schemas | goose | SQL-Dateien, im Programm eingebettet; läuft als Befehl `migrate` vor jeder Rolle |
| OIDC | go-oidc mit `x/oauth2` | Prüft ID-Tokens und Schlüssel; der Ablauf selbst bleibt eigener Code |
| WebSocket | coder/websocket | Kontextbasiert, ohne weitere Abhängigkeiten |
| Linting des Servers | golangci-lint | Sammelt die üblichen Prüfungen für Go |
| Traces | OpenTelemetry für Go: `otel`, `otel/sdk` und der Exporter für OTLP über HTTP | Der Standard, den Tempo und jeder Collector annehmen. Die Spans für Anfragen, Abfragen und Jobs sind eigener Code statt der Instrumentierungen aus `contrib`, die Pfad, Query und SQL aufnähmen; gRPC und protobuf kommen mit dem Exporter trotzdem als indirekte Abhängigkeiten (4.4, M5) |
| Lasttests | Eigenes Programm `nacho-load` in Go, aus den Bausteinen des Servers (`coder/websocket`, `pgx`, die erzeugten Typen der API) | Misst genau, was 4.1 verlangt: Zustellung bis auf jede Verbindung und die Benachrichtigungen; Werkzeuge wie k6 messen Antworten, nicht, wann ein Event bei allen Empfängern ist. Keine neue Abhängigkeit (4.1, M5) |
| Prüfung der Alarmregeln | promtool aus dem Image von Prometheus, nur in `task check` und der CI | Prüft Regeln und spielt Fälle so durch, wie Prometheus sie auswertet; die Ausdrücke des Dashboards bekommt es als Regeln (4.4, M5) |
| Browser-Tests | Playwright | Wie in Storelogix |
| Lokales Postfach | Mailpit | Nimmt jede E-Mail an und hat eine API für die Tests |
| Metriken | prometheus/client_golang | Die Bibliothek zu dem Format, das der Observability-Stack einsammelt (4.4) |
| IDs | google/uuid | UUIDv7, nach Zeit sortierbar, für Primärschlüssel |
| Gleichzeitigkeit | `x/sync` | `errgroup` für die Server einer Rolle, `singleflight` für die Erneuerung eines Tokens |
| YAML lesen, nur in Tests und Skripten | `go.yaml.in/yaml`, im Web-Client `yaml` | Prüfen, dass Code und API-Beschreibung dieselben Fehlercodes und offenen Operationen nennen |
| Klassen der Bausteine im Web-Client | clsx, tailwind-merge, class-variance-authority | Kommen mit den shadcn-Bausteinen: `cn` setzt Klassen zusammen und löst Widersprüche auf, `cva` beschreibt die Varianten eines Bausteins |
| Eingaben prüfen im Web-Client | zod | Für alles, was von außen kommt und keinen erzeugten Typ hat: Suchparameter der Adresse und die Konfiguration im HTML |
| Verhalten der Bausteine im Web-Client | radix-ui | Kommt mit den shadcn-Bausteinen: Dialog, Menü und Schalter mit Tastaturbedienung und ARIA |
| Captcha | ALTCHA: Erweiterung `keycloak-altcha` und Widget `altcha` im Keycloak-Image | Selbst gehostet, ohne Aufruf bei Dritten; Auswahl, Versionen und Prüfung in 5.3 |
| Web Push | Standardbibliothek (`crypto/ecdsa`, `net/http`) | Ein Push ohne Nutzlast braucht nur ein signiertes Token; verschlüsselt wird nichts, und dafür allein gäbe es Bibliotheken (5.9, M4). Keine neue Abhängigkeit |
| Sicherung der Datenbank | Plugin Barman Cloud von CloudNativePG, dafür cert-manager | Der Weg, den CloudNativePG für Sicherungen in S3 vorsieht; die eingebaute Anbindung an Barman ist dort abgekündigt. cert-manager stellt die Zertifikate zwischen Operator und Plugin aus. Beide gehören zum Cluster, nicht zum Chart (7.1, 7.4, M5) |
| Sicherung der Dateien, Kopie nach außerhalb | rclone, als Image | Gleicht S3-Speicher ab, prüft danach und verschlüsselt das Ziel außerhalb (`crypt`); kein eigener Code (7.4, M5) |
| `kubectl` für die Probe der Wiederherstellung | Image `alpine/kubectl`, nur das Programm daraus | Die Probe läuft im Image von PostgreSQL für `psql`; `kubectl` fehlt darin (7.4, M5) |
| Virenscan | Standardbibliothek (`net`) | Das Protokoll von `clamd` sind ein Befehl und Stücke mit ihrer Länge davor; dafür braucht es keine Bibliothek (5.10, M5) |
| Vorschaubilder | `x/image` | Skalieren in guter Qualität (`draw`) und WebP lesen; beides fehlt der Standardbibliothek. PNG, JPEG und GIF liest und schreibt sie selbst. Kein cgo, keine Bibliothek in C im Image (M4). Auch Avatar und Icon eines Space rechnet der Server damit um |

Die Regel „neue Abhängigkeiten nur mit Entscheidung in der Spezifikation“ meint diese beiden Tabellen und für den Web-Client die Tabelle in 5.12: Was eine Rolle oder der Client direkt einbindet, steht an einer der drei Stellen.

**Migrationen** laufen im Init-Container jedes Pods unter einer Sperre in der Datenbank; wer zuerst kommt, migriert, die anderen warten. Solange eine Migration läuft, startet deshalb kein neuer Pod, auch keiner des vorigen Release. Migrationen bleiben darum kurz: Was Minuten dauern kann (Index auf einer großen Tabelle, Daten umschreiben), läuft nicht dort, sondern als Job von `worker`.

### 6.1 Go oder Rust

Entschieden: Go.

Die Last dieses Systems besteht aus Warten: Verbindungen halten, Events weiterreichen, auf Datenbank und NATS warten. In diesem Profil bestimmen Datenbank und Fan-out-Entwurf den Durchsatz, nicht die Sprache.

| | Go | Rust |
|---|---|---|
| Modell für viele Verbindungen | Eine Goroutine je Verbindung, einfach zu schreiben und zu lesen | async mit Tokio, leistungsfähig, aber mit mehr Fallstricken |
| Speicher je Verbindung | Größenordnung einige zehn Kilobyte; im Pod gemessen rund 120 KB samt dem Spielraum der Speicherbereinigung (4.1) | Deutlich weniger |
| Latenzspitzen | Kurze GC-Pausen, für Chat unkritisch | Keine GC-Pausen |
| Build-Zeit | Sekunden; wichtig für die Schleife ändern, bauen, in kind ausrollen | Spürbar länger |
| Umfeld | NATS und die Kubernetes-Werkzeuge sind in Go geschrieben; ausgereifte Bibliotheken für PostgreSQL, OIDC und Jobs | Gute Bibliotheken (axum, sqlx), kleineres Angebot |
| Typsystem | Schlicht | Stärker, Events lassen sich als Enums exakt modellieren |
| Tempo bei Geschäftslogik | Hoch | Niedriger; und Geschäftslogik ist der Großteil des Codes |

Rust gewinnt dort, wo Speicher und Latenzspitzen des Verbindungsdienstes die Kosten bestimmen, also bei Hunderttausenden bis Millionen gleichzeitiger Verbindungen. Die Entscheidung ist umkehrbar: `realtime` hat nur zwei Schnittstellen, das WebSocket-Protokoll und die NATS-Subjects. Diese eine Rolle lässt sich später in Rust neu schreiben, ohne den Rest anzufassen.

## 7. Deployment

### 7.1 Bausteine im Cluster

Alles läuft im Namespace `nacho`.

- Anwendung: Deployments `api`, `realtime`, `worker`. Der Web-Client steckt als statische Dateien im selben Image und wird von `api` ausgeliefert.
- Autoskalierung: `api` nach CPU, `realtime` nach Verbindungszahl, `worker` nach Rückstand der Jobs. Im Chart seit M2 für `api` und `realtime`, seit M4 für `worker`, je Rolle einzuschalten (`autoscaling`) und lokal aus (Vorschlag):
  - `api` skaliert nach der Auslastung der angeforderten CPU.
  - `realtime` skaliert nach CPU und, wenn der Cluster die Metrik `nacho_realtime_connections` je Pod anbietet, nach der Zahl offener Verbindungen je Pod. Dafür braucht es einen Adapter für eigene Metriken (etwa prometheus-adapter); er gehört zum Observability-Stack des Clusters, nicht zum Chart. Ohne ihn bleibt es bei CPU, und die kleinste Zahl der Pods muss mit `realtime.maxConnections` je Pod für alle Verbindungen reichen (5.8). Das Ziel je Pod liegt unter dieser Grenze; im Beispiel für Produktion 2000 bei 5000 (Vorschlag, M5).
  - `realtime` wird langsam kleiner: frühestens nach zehn ruhigen Minuten und einen Pod je zwei Minuten, weil jeder Pod, der geht, seine Clients umziehen lässt (5.8).
  - Mit Autoskalierung steht im Deployment keine Zahl von Pods mehr, damit ein Rollout sie nicht zurücksetzt.
  - `worker` skaliert nach CPU und, wenn der Cluster `nacho_jobs_waiting` (5.9) als externe Metrik anbietet, nach dem Rückstand: der Zahl der wartenden Jobs, geteilt durch die Zahl der Pods (`autoscaling.worker.targetWaitingJobs`; 0 lässt die Metrik weg). CPU zeigt die Jobs, die rechnen (Vorschaubilder, Suchindex); Jobs, die auf einen Push-Dienst oder den Mailserver warten, zeigt nur der Rückstand.
  - Der Rückstand gilt der ganzen Warteschlange, nicht einem Pod; deshalb ist er für den Autoscaler eine externe Metrik (`external.metrics.k8s.io`) und keine je Pod. Der Adapter dafür (etwa prometheus-adapter) gehört wie der für `realtime` zum Observability-Stack. Seine Regel liefert eine Zahl für den Namespace: je Warteschlange den höchsten Wert der Pods, über die Warteschlangen addiert, etwa `sum(max by (queue) (nacho_jobs_waiting))`. Addierte sie die Pods, wüchse der Wert mit jedem neuen Pod, und die Rolle liefe bis zur Obergrenze hoch.
  - Fehlt die Metrik, weil der Adapter fehlt oder die Datenbank nicht antwortet, baut der Autoscaler keine Pods ab und skaliert sonst nach CPU.
- PodDisruptionBudgets, NetworkPolicies und Verteilung über Knoten für alle Rollen.
- NetworkPolicies im Einzelnen (Vorschlag, M5; `networkPolicies`):
  - In den Namespace kommt nur, was eine Regel zulässt. `api` und `realtime` nehmen HTTP nur vom Ingress-Controller an; den internen Port von `api` erreichen Keycloak (Rückkanal, 5.3) und Prometheus, den der anderen Rollen nur Prometheus. Den Solver, den cert-manager für HTTP-01 im Namespace anlegt, erreicht der Ingress-Controller.
  - PostgreSQL erreichen die drei Rollen, deren Migrationen im selben Pod laufen, und Keycloak; die Instanzen erreichen sich für die Replikation, der Operator jede Instanz für ihren Stand. NATS erreichen die drei Rollen, die Knoten sich untereinander. Den Objektspeicher erreichen `api`, `worker` und über den Ingress die Browser, `clamd` nur `worker`, Keycloak der Ingress-Controller, keycloak-config-cli und `worker` für die Admin-API (5.3).
  - Den Speicher der Sicherung erreichen nur die Instanzen von PostgreSQL, die der Kopie aus der Probe, der Job, der die Buckets anlegt, und die beiden Abgleiche; die Anwendung nicht. Den Objektspeicher der Dateien liest dazu der Abgleich der Dateien, PostgreSQL die Probe für ihr Zeichen; ihre Kopie erreichen nur sie und der Operator (7.4).
  - Ausgehend ist nur `clamd` beschränkt: auf DNS und HTTPS ins Internet für die Signaturen, nie in private Netze; mit der Testsignatur auf nichts. Die Rollen und Keycloak sprechen Dienste an, deren Adressen wechseln und die eine NetworkPolicy nur als Adressbereich kennt: Push-Dienste, Mailserver, Google und Microsoft, Keycloak über seinen öffentlichen Namen. Eine Grenze nach Namen braucht ein Netzwerk-Plugin, das sie kennt; das ist kein Standard.
  - Wo Ingress-Controller, Prometheus und der Operator von CloudNativePG laufen, sagen je ein Selektor für ihren Namespace; die Vorgabe sind `traefik`, `monitoring` und `cnpg-system`. Die Prüfungen des Kubelet gehen an den Regeln vorbei.
  - Geprüft wird das im lokalen Cluster, dessen Netzwerk-Plugin NetworkPolicies durchsetzt: `task test:network` startet kurzlebige Pods mit den Labels je einer Rolle und erwartet für jeden Baustein offen oder zu; die CI läuft es nach `task up`.
- Pod Security „restricted“ (Vorschlag, M5): Der Namespace trägt `pod-security.kubernetes.io/enforce=restricted`. Das Label setzt, wer den Namespace anlegt, lokal `task up`; der Chart legt seinen Namespace nicht an. Alle Pods des Charts erfüllen es, auch NATS: ohne Root, ohne Rechte, mit schreibgeschütztem Dateisystem und einem kleinen flüchtigen `/tmp`, das JetStream verlangt, auch wenn es nichts darin speichert.
- Datenspeicher, alle im Cluster: PostgreSQL (Datenbanken `nacho` und `keycloak`), Objektspeicher für Dateien, getrennter Objektspeicher für Sicherungen.
- Objektspeicher für Dateien (Vorschlag, M4): ein Bucket (`objectStore.bucket`, Vorgabe `nacho`), den `api` anlegt und für Uploads aus dem Browser einrichtet (5.10). `api` und `worker` erreichen ihn im Cluster, Browser unter `files.nacho.example`; der Ingress dort leitet nur den Pfad des Buckets weiter, alles andere am Speicher bleibt im Cluster. Der Ingress-Controller muss Anfragen bis 100 MiB durchlassen und ihnen Zeit geben: Traefik bricht das Lesen einer Anfrage in der Vorgabe nach 60 Sekunden ab (`readTimeout` des Entrypoints), lokal steht die Grenze deshalb auf 15 Minuten, so lange wie die Adresse eines Uploads gilt. Mit `objectStore.enabled=false` nutzt die Anwendung einen S3-Dienst außerhalb des Charts (`objectStore.external`): Er muss Buckets über den Pfad adressieren und bedingtes Schreiben beherrschen (`PUT` mit `If-None-Match: *` lehnt er mit `412` ab, wenn das Objekt schon besteht; das bieten AWS S3, Cloudflare R2, MinIO, Ceph und RustFS), und der Betrieb legt dort den Bucket an und erlaubt der Origin der Anwendung in dessen CORS-Regeln `PUT` mit den Headern `content-type` und `if-none-match`.
- Verbund (Vorschlag, M5): In der Vorgabe ist der Speicher ein Pod mit einem Volume. Mit `objectStore.replicas` von 4 bis 16 verteilt RustFS jedes Objekt mit Erasure Coding über alle Pods. Fällt einer aus, liest und schreibt der Verbund weiter; fehlen zwei von vier, liest er nur noch (10, Frage 2). Die Pods stehen auf verschiedenen Knoten (`objectStore.separateNodes`, lokal nur versucht) und finden sich über einen Headless Service. Ein PodDisruptionBudget lässt nur einen zugleich gehen. Die Zahl gilt ab der ersten Installation: Aus einem Pod wird kein Verbund und aus einem Verbund kein größerer, ohne die Dateien umzuziehen. Die Redundanz trägt im Verbund RustFS selbst; seine Volumes muss der Cluster nicht noch einmal replizieren.
- NATS mit drei Knoten, ohne Volumes. Seit M3 mit JetStream, nur im Arbeitsspeicher (höchstens 256 MiB je Knoten) und nur für Presence (5.8); `realtime` erfährt die Zahl der Knoten (`NACHO_NATS_REPLICAS`) und verteilt den Speicher auf alle. Ein NATS außerhalb des Charts braucht dasselbe. Je Knoten 384 MiB angefordert und 768 MiB als Grenze, mit `GOMEMLIMIT` darunter, verteilt über die Knoten des Clusters (Vorschlag, M5).
- Web Push (Vorschlag, M4): Mit `push.enabled` (Vorgabe: an) bekommen `api` und `worker` den privaten Schlüssel aus einem eigenen Secret; `api` nennt Browsern daraus den öffentlichen, `worker` signiert damit (5.9). Der Schlüssel bleibt, solange die Umgebung besteht: Mit einem neuen müssen sich alle Browser neu anmelden, was sie beim nächsten Öffnen tun. `worker` ruft die Push-Dienste der Browser im Internet über HTTPS; `push.extraHosts` lässt weitere zu, lokal einen Namen für die Browser-Tests, unter dem niemand antwortet. Ohne `push.enabled` gibt es kein Web Push und kein Secret dafür.
- Keycloak.
- ClamAV (seit M5, Vorschlag): `clamd` mit `freshclam` im selben Pod als eigenes Deployment hinter dem Service `nacho-clamd` (Port 3310), in der Vorgabe mit zwei Replikaten, 2 GiB angefordert und 4 GiB als Grenze. Eine Autoskalierung nach CPU ist vorbereitet (`autoscaling.clamd`) und aus: Jeder neue Pod lädt erst eine Minute lang Signaturen. `worker` bekommt die Adresse als `NACHO_CLAMD_ADDRESS` (5.10).
- E-Mail: Keycloak und `worker` verschicken über denselben SMTP-Server. Er steht einmal im Chart (`smtp`), mit Absender, Art der Verschlüsselung und einem Secret für die Anmeldung.
- Der interne Port von `api` (9090) ist als zweiter Port des Service im Cluster erreichbar, damit Keycloak beendete Sitzungen melden kann (5.3). Der Ingress leitet nur den öffentlichen Port weiter.
- Hostnamen: `app.nacho.example` (Anwendung), `auth.nacho.example` (Keycloak), `files.nacho.example` (Objektspeicher für Uploads und Downloads). Die echte Domain ist offen (10).
- Keycloak zeigt nach außen nur den Realm der Anwendung und die Dateien seiner Seiten. Die Admin-Konsole und die anderen Realms, `master` und was ein Admin anlegt, leitet der Ingress nur mit `keycloak.exposeAdmin` weiter, lokal (Vorschlag, M5). Die Browser-Tests legen dort einen Realm als Stellvertreter für Google und Microsoft an.
- Grenze je IP-Adresse vor der Anmeldung (seit M5, Vorschlag): Mit `ingress.signInRateLimit.enabled` (Vorgabe: an) legt der Chart eine Middleware von Traefik an und hängt sie an die Ingresse von Keycloak und von `/auth/` der Anwendung (5.7). Sie setzt Traefik voraus; mit einem anderen Ingress-Controller wird sie abgeschaltet und dort eingerichtet. Steht vor Traefik ein Proxy, der die Adresse nur in `X-Forwarded-For` weitergibt, sagt `ipDepth`, wie viele es sind; sonst zählen alle Anfragen für die Adresse des Proxys. Ein Load-Balancer auf Ebene 4 schreibt keinen Header: Durch ihn sieht Traefik die Adresse des Absenders nur mit `externalTrafficPolicy: Local` an seinem Service oder mit dem PROXY-Protokoll, sonst die eines Knotens, und alle teilen sich wenige Grenzen. Nennt `ingress.annotations` schon Middlewares, hängt der Chart die Grenze dahinter an. `api.rateLimitFactor` vervielfacht die Grenzen der häufigen Aktionen, in Produktion bleibt er 1.

Vorausgesetzt und nicht Teil des Charts: Ingress-Controller, cert-manager, External Secrets mit OpenBao, ArgoCD, Observability-Stack, die Operatoren für PostgreSQL mit dem Plugin Barman Cloud (seit M5), für die Autoskalierung der metrics-server.

Secrets, die der Chart erwartet und nicht selbst anlegt, außer lokal mit festen Entwicklungswerten: die Zugänge zu PostgreSQL, der Client und der Admin von Keycloak, die Schlüssel für Sessions, der Zugang zum SMTP-Server, der Zugang zum Objektspeicher, seit M1 der Schlüssel des Captchas, seit M4 der Schlüssel für Web Push (wenn eingeschaltet), seit M5 der Zugang zum Speicher der Sicherung und, wenn eingeschaltet, Zugang und Schlüssel für die Kopie außerhalb, und, wenn eingeschaltet, die Client-Secrets von Google und Microsoft. Die Namen stehen unter `secrets` in `.infra/values.yaml`.

Mit `externalSecrets.enabled` legt der Chart sie über External Secrets an (Vorschlag, M5): je Secret ein ExternalSecret, das alle Felder des Eintrags `<prefix>/<Name des Secrets>` aus dem Store `externalSecrets.storeRef` übernimmt, in der Vorgabe `nacho/nacho-app` und so weiter aus dem ClusterSecretStore `openbao`. Angelegt werden nur die Secrets, die die übrigen Schalter brauchen, etwa das für SMTP nur mit `smtp.auth`. Der Store, der OpenBao anspricht, gehört zum Cluster; mit `devSecrets` zusammen verweigert der Chart die Installation. Ein neuer Wert in OpenBao erreicht das Secret nach `refreshInterval` (eine Stunde) und die Pods erst bei ihrem nächsten Start. Welche Einträge mit welchen Feldern, wie sie entstehen und was beim Wechsel eines Schlüssels zu beachten ist, steht in `docs/operations.md`; dort auch ein Beispiel der Values einer Produktionsumgebung (`docs/values.production.yaml`), das `task chart:check` mitprüft.

### 7.2 Lokal mit kind

Gegen kind spricht nichts. Es startet schnell, läuft in CI genauso wie auf dem Laptop und kann mehrere Knoten simulieren, was für Tests von Rollouts und Pod-Ausfällen nützt. Storelogix läuft lokal mit Docker Compose; für Nacho ist kind die bessere Wahl, weil Verbindungsabbau beim Rollout, Skalierung von `realtime` und NetworkPolicies zum Kern des Produkts gehören und sich nur in einem Cluster prüfen lassen.

- Dasselbe Helm-Chart wie in Produktion mit eigener Values-Datei.
- `task up` legt den Cluster an, installiert die vorausgesetzten Bausteine in schlanker Form und rollt alles aus; `task web` startet den Vite-Server auf dem Host mit Hot Reload gegen den laufenden Cluster, wie `task frontend` in Storelogix.
- `task deploy` baut die Images, lädt sie in den Cluster und rollt aus. Jedes Image trägt eine Kennung aus dem Inhalt seiner Quellen; was sich nicht geändert hat, wird weder neu gebaut noch neu gestartet. Tilt, das bei jeder Änderung von selbst neu baut, ist noch nicht eingerichtet (9).
- Alle Datenspeicher laufen im Cluster, wie in Produktion, nur mit je einer Instanz. Sicherung und Wiederherstellung lassen sich deshalb lokal und in CI proben (`task test:restore`). Den Verbund des Objektspeichers prüft `task test:object-store-failover` ohne Cluster, mit vier Containern im Docker (10, Frage 2).
- E-Mails landen in einem lokalen Postfach (Mailpit).
- Lokale Hostnamen mit TLS aus einer lokalen Zertifizierungsstelle (mkcert), damit Cookies und OIDC sich wie in Produktion verhalten: `app.nacho.localhost`, `auth.nacho.localhost`, `files.nacho.localhost` und `mail.nacho.localhost`, alle auf Port 8443. Namen unter `localhost` löst jeder Browser ohne Eintrag in `/etc/hosts` auf den eigenen Rechner auf; Port 443 ist auf Entwicklungsrechnern oft belegt.
- Alle Aufgaben arbeiten mit einem eigenen Kubeconfig unter `dev/.local/` und erreichen keinen anderen Cluster: `kubectl` und `helm` bekommen Datei und Kontext bei jedem Aufruf als Argument, unabhängig davon, worauf die Shell gerade zeigt.
- Kein Observability-Stack im Standard; er lässt sich bei Bedarf zuschalten. ClamAV läuft seit M5 mit, aber nur mit der Signatur der Testdatei EICAR (5.10): Die echten Signaturen bräuchten mehrere Gigabyte und eine Minute bei jedem Start (Vorschlag).

Bekannter Stolperstein: Keycloak muss für den Browser und für die Pods unter demselben Namen erreichbar sein, sonst stimmt der Aussteller im Token nicht. Das wird über einen DNS-Eintrag im Cluster gelöst und gehört zur Grundeinrichtung: CoreDNS beantwortet `auth.nacho.localhost` mit der Adresse des Ingress-Controllers, der im Cluster auf demselben Port hört wie auf dem Laptop, und die Pods vertrauen der lokalen Zertifizierungsstelle.

### 7.3 Wo lokal und Produktion zwangsläufig abweichen

| Thema | Lokal (kind) | Produktion |
|---|---|---|
| Zugang von außen | Port-Weiterleitung auf den Laptop | Load Balancer des Anbieters |
| Zertifikate | Lokale Zertifizierungsstelle | Let's Encrypt |
| Speicher | Lokale Volumes, flüchtig | Replizierte Volumes |
| Replikate | Je eins | Mindestens zwei je Rolle; PostgreSQL mit Replikat |
| Secrets | Feste Entwicklungswerte | OpenBao über External Secrets |
| E-Mail | Mailpit | SMTP-Anbieter |
| Observability | aus | an |
| Virenscan | nur die Signatur der Testdatei EICAR | Signaturen von ClamAV, alle zwei Stunden aktualisiert |
| Rate Limits | häufige Aktionen mit zwanzigfachem Spielraum, je IP-Adresse 100 Anfragen je Sekunde mit einem Stoß von 400: Die Browser-Tests kommen alle von einer Adresse | wie in 5.7 |

### 7.4 Datenhaltung im Cluster, Sicherung und Wiederherstellung

**Was wo liegt.**

| Daten | System | Sicherung |
|---|---|---|
| Daten der Anwendung; Logins, Passwörter und zweite Faktoren in Keycloak | PostgreSQL mit CloudNativePG: ein Primärknoten, ein Replikat, zwei Datenbanken | Write-Ahead-Log laufend, Vollsicherung täglich, beides in den Backup-Objektspeicher. Wiederherstellung auf jeden Zeitpunkt der letzten 30 Tage |
| Hochgeladene Dateien | Objektspeicher | Täglicher Abgleich in den Backup-Objektspeicher; gelöschte Objekte bleiben 30 Tage erhalten |
| Events, Presence | NATS, nur im Arbeitsspeicher | Keine. Ein Neustart leert es folgenlos |
| Konfiguration und Secrets | Git und OpenBao | Außerhalb dieses Projekts |

Storelogix betreibt PostgreSQL als einfaches StatefulSet und sichert per Dump. Das reicht hier nicht: Ein Dump verliert alles seit dem letzten Lauf, das Ziel sind höchstens 5 Minuten. Die laufende Sicherung des Write-Ahead-Logs erreicht das; alle 5 Minuten wird ein Abschnitt spätestens geschlossen und weggeschrieben.

**Der Backup-Objektspeicher ist eine eigene Instanz** mit eigenen Volumes auf anderen Knoten als der Objektspeicher der Dateien und die Datenbank. So übersteht die Sicherung den Verlust der Datenbank-Volumes und den Verlust des Datei-Speichers. Ein Verbund für die Dateien übersteht den Verlust eines Knotens selbst; neben einem seiner Pods darf die Sicherung stehen, sonst bräuchte der Cluster einen fünften Knoten (Vorschlag, M5).

**Die Grenze dieses Aufbaus.** Daten und Sicherung liegen im selben Cluster. Ein Bedienfehler, eine defekte Datenbank oder ein verlorenes Volume sind abgedeckt; der Verlust des Clusters oder seines Speichersystems ist es nicht. Vor dem ersten zahlenden Kunden braucht es deshalb eine Kopie außerhalb. Sie ist derselbe Abgleich mit einem zweiten Ziel: ein beliebiger S3-Endpunkt, eingetragen im Chart. Was den Cluster verlässt, wird vorher verschlüsselt, wie in Storelogix. Der Weg dorthin ist seit M5 im Chart; wohin, ist offen (10).

**Datenbank und Dateien passen nach einer Wiederherstellung zusammen.** Ein Objekt wird nie überschrieben und erst 30 Tage nach dem Löschen endgültig entfernt. Eine Datenbank, die auf einen Zeitpunkt der letzten 30 Tage zurückgesetzt wird, findet deshalb jede Datei, auf die sie verweist. Hält die Sicherung länger (`backup.retentionDays` über 30), liegen die Objekte, die der Speicher der Dateien seit dem Zeitpunkt schon entfernt hat, in der Sicherung bei den verschwundenen; die Anleitung holt sie zurück (Vorschlag, M5).

**Die Wiederherstellung wird geprobt.** Ein wöchentlicher Job stellt die jüngste Sicherung in eine Wegwerf-Datenbank wieder her, prüft sie und misst die Dauer gegen das Ziel von einer Stunde. Schlägt er fehl oder bleibt eine Sicherung aus, gibt es einen Alarm (4.4).

**Im Einzelnen** (Vorschlag, M5; `backup` in `.infra/values.yaml`, `templates/backup.yaml`):

- *Speicher.* Der Chart bringt einen eigenen RustFS mit (`nacho-backup-store`), mit eigenem Volume und eigenem Zugang. Er läuft nicht auf dem Knoten der Datenbank oder des Datei-Speichers: In Produktion verlangt der Chart das (`backup.store.separateNodes: required`), lokal mit einem Knoten versucht er es nur. Im Cluster liegt die Sicherung auf Volumes wie die Daten selbst und ist so verschlüsselt wie sie (4.3). Die Buckets `nacho-db` und `nacho-files` legt ein Job nach jeder Installation und jedem Upgrade an: Weder PostgreSQL noch rclone schreiben in einen, der fehlt. Mit `backup.store.enabled=false` geht die Sicherung an einen S3-Dienst außerhalb des Charts; dort legt der Betrieb die Buckets an.
- *Datenbank.* CloudNativePG sichert über das Plugin Barman Cloud nach `nacho-db`: das WAL laufend, spätestens alle fünf Minuten einen Abschnitt (`archive_timeout`), jede Nacht um 2 Uhr eine Vollsicherung, beides komprimiert. Was keinen Zeitpunkt der letzten 30 Tage mehr herstellen kann, löscht das Plugin. Die erste Vollsicherung entsteht in der ersten Nacht und nicht schon beim Anlegen, weil bei einer frischen Installation der Bucket dann womöglich noch fehlt. Bis dahin ist das WAL allein keine Sicherung.
- *Dateien.* Jede Nacht um 2:30 Uhr gleicht rclone den Bucket der Dateien nach `nacho-files/current` ab und prüft danach, ob alles angekommen ist. Was im Original nicht mehr liegt, verschiebt der Abgleich nach `deleted/<Tag>`, und dort bleibt es 30 Tage. Weil Objekte nie überschrieben werden (5.10), genügt der Vergleich nach Größe.
- *Außerhalb.* Mit `backup.offsite.enabled` spiegelt ein Job stündlich beide Buckets an ein S3-Ziel außerhalb, verschlüsselt mit rclone `crypt`: Inhalte und Namen sind dort ohne die beiden Schlüssel aus dem Secret `backupOffsite` nicht lesbar, und die Schlüssel gehören deshalb auch an einen Ort außerhalb des Clusters. Geht der Cluster verloren, fehlt dort höchstens die letzte Stunde. Das Ziel ist ein Spiegel: Was in der Sicherung geht, geht auch dort. Schutz gegen Löschen am Ziel, etwa eine Objektsperre, richtet der Betrieb dort ein. Lokal ist das Ziel ein dritter Bucket im selben Speicher, nur um den Weg zu proben.
- *Probe.* Sonntags um 4 Uhr setzt ein Job ein Zeichen in die Datenbank, in ein eigenes Schema `nacho_restore_check`, das die Anwendung nicht kennt. Er wartet, bis das WAL mit dem Zeichen archiviert ist, und legt aus der Sicherung eine Kopie mit einer Instanz an (`nacho-restore-copy`). Die Kopie muss das Zeichen tragen, das Schema in derselben Version haben wie das Original und den Realm von Keycloak enthalten, und das alles binnen einer Stunde (`backup.restoreCheck.maxSeconds`). Danach wird die Kopie entfernt, auch wenn etwas scheitert; bleibt sie liegen, scheitert der Job ebenfalls. Am gescheiterten Job hängt der Alarm. In die Datenbanken kommt die Probe über das Netz mit den Logins der Migrationen und von Keycloak. Im Cluster darf sie nur ihre Kopie lesen, ändern und löschen. Anlegen darf sie jeden Cluster des Namespace, denn beim Anlegen prüft RBAC keinen Namen. Die Kopie heißt anders als die Probe: CloudNativePG legt für jeden Cluster ServiceAccount, Role und RoleBinding unter dessen Namen an und überschriebe sonst die der Probe.
- *Neuaufbau.* Ist die Datenbank verloren oder falsch, entsteht der Cluster `nacho-postgres` mit `postgres.recovery` aus der Sicherung statt leer, auf einen Zeitpunkt (`targetTime`) oder bis zum Ende des WAL. Datenbanken, Rollen und Keycloak kommen mit; die Passwörter setzt CloudNativePG aus den Secrets. Danach schreibt er in einen neuen Ordner des Buckets (`backup.serverName`, etwa `nacho-postgres-2`), denn in einen Ordner schreibt nur ein Cluster; der Chart verweigert denselben Namen. Die Schritte, auch für den Verlust der Dateien oder des ganzen Clusters, stehen in `docs/operations.md`. Geprobt ist der Aufbau einmal lokal als Kopie neben dem laufenden Cluster: Stand bis zum Zeitpunkt und nicht danach, Anmeldung aller drei Logins, WAL und Vollsicherung im neuen Ordner.
- *Löschungen überdauern den Neuaufbau* (Vorschlag, M5). Auf einen Zeitpunkt gesetzt, hat die Datenbank jede Löschung eines Accounts danach vergessen, und die Person wäre mit allem zurück, auch bei Keycloak. `account_delete` legt deshalb als ersten Schritt eine leere Markierung `deleted-accounts/<Tag des Löschens>/<ID des Accounts>` in den Speicher der Dateien, den der Neuaufbau nicht zurücksetzt. `account_deletions_redo` liest die Markierungen beim Start von `worker` und alle 15 Minuten. Jede Löschung, deren Account wieder da ist, beginnt er neu, ohne Adresse oder letzten Owner noch einmal zu prüfen: Die Person hat sie verlangt. Ist der Account im neu aufgebauten Stand letzter aktiver Owner eines Space, bleibt der Space ohne Owner, und das Log von `worker` nennt ihn. Eine Markierung geht nach 90 Tagen; deshalb lässt der Chart für `backup.retentionDays` höchstens 85 Tage zu. Wird auch der Speicher der Dateien aus der Sicherung zurückgeholt, fehlen die Markierungen seit dem letzten Abgleich.
- *Proben lokal und in der CI.* `task test:restore` macht eine Vollsicherung und startet je einen Job aus den CronJobs für die Dateien, für die Kopie nach außerhalb und für die Probe. Es scheitert, wenn einer davon scheitert oder die Kopie liegen bleibt. Die meiste Zeit wartet die Probe darauf, dass PostgreSQL den Abschnitt mit dem Zeichen abgibt, bis zu fünf Minuten; die Wiederherstellung selbst dauert lokal etwa eine Minute.

**Wechsel auf Managed Services bleibt offen.** Die Anwendung kennt nur eine PostgreSQL-Verbindung und einen S3-Endpunkt und nutzt nichts, was ein verwaltetes PostgreSQL oder ein S3-Dienst nicht bietet. Im Chart ist jeder Datenspeicher einzeln abschaltbar und durch eine externe Adresse ersetzbar. Ein Wechsel ist dann ein Datenumzug und eine Änderung der Values, keine Änderung am Code. Fest ist dabei der Name des Logins der Anwendung, `nacho_app`: Die Migrationen vergeben ihre Rechte an ihn, und die Rollen starten mit keinem anderen. Sie starten auch nicht, wenn `nacho_app` Superuser ist, Row-Level Security umgehen darf, Tabellen besitzt oder einer Rolle angehört, für die eines davon gilt, etwa nach `grant nacho_migrate to nacho_app`: Für den Eigentümer einer Tabelle und alle, die ihm angehören, gilt Row-Level Security nicht.

### 7.5 CI/CD

- Bei jedem Pull Request: `task check` (Formatierung, Linting, Typen, Unit-Tests, Abgleich der generierten API-Typen), Integrationstests gegen echtes PostgreSQL und NATS, Tests der Mandantentrennung.
- Vor jedem PR läuft der Review-Skill `nacho-review` in drei Durchgängen (Logik, Kontext, Zuschnitt), ausgeführt von einem Subagenten mit frischem Kontext.
- Die API-Beschreibung wird gegen das letzte Release verglichen; ein Breaking Change braucht einen entsprechend markierten Commit. Wie in Storelogix.
- End-to-End-Tests im Browser gegen einen kind-Cluster in CI, mit zwei angemeldeten Personen in getrennten Browser-Kontexten: bei jedem Build von `main` und von Hand für einen beliebigen Branch, nicht bei jedem Pull Request. Ein Lauf belegt den eigenen Runner rund eine halbe Stunde.
- Produktion über ArgoCD: Der gewünschte Zustand steht im Repository.

## 8. Aufbau des Repositorys

Wie in Storelogix: Im Root liegen nur diese Ordner und die Dateien, die von dort aus starten.

```
apps/server/     Go: Rollen api, realtime, worker; Migrationen; openapi/openapi.yaml
apps/web/        React-Client
apps/keycloak/   Image mit Theme (Login-Seiten, E-Mails) und der Captcha-Erweiterung
.infra/          Helm-Chart, darin der Realm von Keycloak
dev/             nur für lokal: kind-Konfiguration, Values und Skripte für den lokalen Cluster
tests/           Tests gegen den laufenden Stack; Browser-Tests in tests/e2e/
docs/            Spezifikation, Fachdoku und Betrieb mit einem Beispiel der Values
.claude/skills/  nacho-review: Prüfung vor jedem PR, mit den bisher bemängelten Mustern
.github/         CI
Taskfile.yml  README.md  AGENTS.md  CLAUDE.md  .dockerignore
```

## 9. Meilensteine

| # | Inhalt | Ergebnis |
|---|---|---|
| M0 | Fundament: Repository, kind, Taskfile, Ingress, PostgreSQL mit CloudNativePG, NATS, Objektspeicher, Keycloak mit Realm und Theme, CI | Registrierung und Login funktionieren lokal von Anfang bis Ende |
| M1 | Accounts, Google und Microsoft, Auswahl und Einbau des Captchas, Spaces, Space-Switcher, Einladungen, Rollen mit mehreren Ownern, Mandantentrennung mit Tests | Zwei Personen in zwei Spaces, sauber getrennt |
| M2 | Channels mit Standard-Channels, Direktnachrichten, Nachrichten in Echtzeit, Lesestand | Benutzbarer Chat |
| M3 | Threads, Reactions, Mentions, Slash-Commands, Presence, Tipp-Anzeige | Chat, der Zusammenarbeit im Alltag trägt |
| M4 | Dateien mit Prüfstatus und Sperre, Suche, Benachrichtigungen | Umfang v1 vollständig |
| M5 | Härtung: Virenscan mit ClamAV, Sicherung mit Kopie außerhalb und geprobter Wiederherstellung, Rate Limits, Export und Löschung, Alarmregeln und Dashboards, Lasttests, Produktionsumgebung | Bereit für erste Kunden |

**Stand M5.** Umgesetzt und getestet: der Virenscan mit ClamAV, die Rate Limits je Account, Mitglied, Space und IP-Adresse, NetworkPolicies und Pod Security „restricted“, die Sicherung mit Kopie außerhalb und geprobter Wiederherstellung, das Löschen eines Accounts, E-Mails an die Adresse, die Keycloak gerade hält, Auskunft über den Account und Export eines Space, Alarmregeln, Dashboard und Traces für den Observability-Stack, Secrets über External Secrets, der Neuaufbau der Datenbank aus der Sicherung, eine Anleitung für den Betrieb mit dem Beispiel der Values einer Produktionsumgebung, Lasttests bis 10 000 Verbindungen, die Grenze der Verbindungen je `realtime`-Pod, die Suche auf dem Server in der Auswahl von Mitgliedern und im Filter „Geschrieben von“, Sortierfolgen aus ICU, die Leiste für Benachrichtigungen, der Fokus nach dem Verschwinden seiner Zeile, ein Worker mit Zeitgrenze für lange Texte, der Objektspeicher als Verbund mit Ausfalltest und Löschungen von Accounts, die einen Neuaufbau der Datenbank überdauern.

Offen oder bewusst nicht in M5:

| Thema | Kommt mit |
|---|---|
| `clamd` mit den Signaturen von ClamAV (`clamav.signatures=official`) ist in keinem Cluster gelaufen: Lokal, in der CI und in den Integrationstests kennt es nur die Testdatei EICAR. Geprüft ist das Image in einem Container wie im Pod, unter uid 1000 und mit schreibgeschütztem Dateisystem: Der Init-Container legt die Signaturen ab, `freshclam` holt neuere, und die Prüfung auf Bereitschaft besteht. Gestartet ist `clamd` mit allen Signaturen nur außerhalb des Charts | Erste Umgebung |
| Ein Export, der die Dateien selbst enthält, und einer als Job, der eine Datei im Objektspeicher ablegt und per E-Mail Bescheid gibt: Der Web-Client hält den Export bis zum Speichern im Speicher, was bei sehr großen Spaces an Grenzen stößt (3.15, 5.7) | Wenn ein Kunde es braucht |
| Alarmregeln und Dashboard sind in keinem Prometheus und keinem Grafana gelaufen, denn lokal gibt es keinen Observability-Stack. Geprüft sind die Regeln mit `promtool` samt Fällen, die Ausdrücke des Dashboards auf ihre Form, die Namen und Labels der Metriken im lokalen Cluster und die Vorlagen mit `helm lint`. Ob die Schwellen passen, zeigt erst der Betrieb (4.4) | Erste Umgebung mit Observability-Stack; die Schwellen im Betrieb, denn die Lasttests liefen ohne Prometheus (4.1) |
| Traces sind an keinen Tempo gegangen: Geprüft ist, dass die Spans bei einem Empfänger im Test unter `/v1/traces` ankommen und was sie tragen. Events über NATS, WebSocket-Nachrichten und Aufrufe nach außen haben keine Spans (4.4) | Erste Umgebung mit Observability-Stack; weitere Spans bei Bedarf |
| Eine Produktionsumgebung gibt es nicht: Domain, Cluster, OpenBao und das Ziel der Kopie außerhalb sind offen (10). Die ExternalSecrets sind nur gegen das Schema von External Secrets geprüft, nicht gegen OpenBao; die Regeln für prometheus-adapter in `docs/operations.md` sind ungeprüft | Erste Umgebung |
| Nach einem Neuaufbau der Datenbank auf einen Zeitpunkt sind auch die Löschungen danach rückgängig, und nichts außerhalb der Datenbank hält fest, welche Accounts das waren (7.4) | Vor dem ersten Kunden, also M5; erledigt: Eine Markierung im Objektspeicher hält jede Löschung fest, und `account_deletions_redo` beginnt sie nach einem Neuaufbau neu (7.4) |

**Stand M4.** Umgesetzt und getestet: Dateien an Nachrichten mit Upload direkt in den Objektspeicher, Prüfstatus und Sperre, Vorschaubildern, Kontingent und Aufräumen; die Suche über Nachrichten und Dateinamen eines Space mit Filtern, Hervorhebung, Suchsprache je Space und eigener Ansicht; Benachrichtigungen mit der Stufe je Konversation, `/mute` und `/unmute`, im Browser, über Web Push und per E-Mail, mit den Schaltern im Profil; E-Mails der Anwendung in Text und HTML; die Autoskalierung von `worker` im Chart mit der Metrik für den Rückstand der Jobs; Avatar des Accounts und Icon eines Space als Bild.

Bewusst nicht in M4, obwohl an anderer Stelle beschrieben:

| Thema | Kommt mit |
|---|---|
| Der Virenscan: Der Prüf-Job gibt jede Datei frei, und bei einem Fund erfährt die hochladende Person nichts (5.10) | M5, mit ClamAV; erledigt |
| Uploads, Suche, Avatar und Icon als Bild und die Routen für Stufe, Push-Anmeldung und Benachrichtigungen haben noch keine Bremse (3.12, 5.7, 5.10) | M5, mit den Rate Limits; erledigt |
| Anzeigename und Avatar je Space zu überschreiben (3.1): Bisher gelten Name und Bild des Profils in allen Spaces | Bei Bedarf |
| Der Filter „Verfasser“ der Suche lädt die ganze Mitgliederliste des Space, wie die Auswahl von Mitgliedern für Channels und Direktnachrichten (3.12) | M5, mit den Lasttests; erledigt: Beide suchen auf dem Server |
| Die Vorschau einer Einladung zeigt das Icon eines Space nur als Emoji, nicht als Bild: Wer noch nicht Mitglied ist, bekommt das Bild nicht (3.4) | Bei Bedarf |
| Ein neuer Avatar erreicht andere erst, wenn sie das nächste Mal laden; Nachrichten, die schon im Browser stehen, zeigen bis dahin das alte Bild (3.1) | Bei Bedarf |
| Ein Vorschaubild für WebP, das verlustfrei oder mit komprimiertem Alphakanal gespeichert ist: Was sein Decoder braucht, lässt sich vorher nicht begrenzen (3.11). Dafür müsste ein eigener Prozess mit fester Grenze für den Arbeitsspeicher entpacken. Für ein animiertes WebP hilft das nicht: Es braucht einen anderen Decoder, denn der jetzige liest keine Animation | Bei Bedarf (Vorschlag, M5): Sicher ist es schon, denn der Server entpackt solche Bilder nicht; sie stehen als Datei ohne Vorschaubild da. Ein eigener Prozess lohnt erst, wenn viele solche Bilder geteilt werden |
| Nach dem bestätigten Widerrufen einer Einladung oder Entfernen eines Mitglieds steht der Fokus am Anfang des Dokuments: Die Zeile, von der die Rückfrage ausging, ist weg. Ebenso nach „Erneut versuchen“ in einer Fehleransicht, die während des neuen Versuchs der Ladeanzeige weicht (Trefferliste der Suche, Mitglieder, Threads, Einladungen). Das besteht seit M1; Bildfeld, Filter der Suche und Channel-Mitglieder führen ihn in M4 an ein Element, das bleibt | M5, mit der Härtung; erledigt (5.12) |
| Ein Hinweis in der Anwendung, der zum Einschalten der Benachrichtigungen auffordert: Wer sie will, erlaubt sie im Profil (3.14) | M5, mit der Härtung; erledigt: eine Leiste über dem Inhalt |
| Der Abgleich der E-Mail-Adresse ohne Zutun der Person: Die E-Mail über Ungelesenes geht an die Adresse, die die Anwendung zuletzt gesehen hat (5.3) | M5, mit Export und Löschung; erledigt |
| Web Push ist gegen keinen echten Push-Dienst geprüft. Die Tests des Servers rufen einen Stellvertreter; der Browser der Tests zeigt keine Benachrichtigungen und kennt keinen Push-Dienst, sodass sie Erlaubnis, Fokus und Anmeldung nachstellen und den Service Worker von Hand wecken (3.14, 5.9) | Erste Umgebung mit öffentlicher Adresse; M5 hat keine (Stand M5) |
| Ein Push, der nichts Neues findet, weil inzwischen alles gelesen ist, zeigt nichts. Browser dulden das nur begrenzt: Chrome zeigt dann selbst einen Hinweis, Safari kann die Anmeldung zurückziehen; der Browser meldet sich beim nächsten Öffnen der Anwendung neu an (3.14) | Mit der ersten Umgebung beobachten |
| Eine Nachricht benachrichtigt neben denen, die sie nennt, höchstens 10 000 Mitglieder. `message_notify` läuft in der allgemeinen Warteschlange, ein Job je Nachricht. Lokal gemessen: `@channel` an 10 000 Mitglieder braucht gut 2 s, eine gewöhnliche Nachricht etwa 30 ms (3.14, 4.1, 5.9) | M5, mit den Lasttests; gemessen. Mit der ersten Umgebung beobachten |
| Für einen anderen Space als den gezeigten kennt der Client nur die Zahl der stummen Konversationen, nicht welche. Trifft dort eine Nachricht ein, fragt er die Zähler deshalb neu, statt sie fortzuschreiben, höchstens einmal je Sekunde (5.7, 5.12). Die Lasttests (4.1) kennen nur einen Space und messen das nicht | Mit der ersten Umgebung beobachten: Kennungen statt der Zahl, wenn es sich als zu viel erweist |
| Hinter einem `push_wake`, der noch läuft, folgt ein zweiter Push, der meist nichts Neues findet; der Service Worker stellt dann die neueste Benachrichtigung noch einmal hin. Ob jeder Browser das still tut (gleiches `tag`, kein neues Signal), ist an keinem echten Gerät geprüft (3.14, 5.9) | Mit der ersten Umgebung beobachten |
| Die Liste der Push-Dienste nennt die Namen, unter denen die Browser heute Adressen vergeben. Vergibt einer Adressen unter einem weiteren Namen, scheitert die Anmeldung dieses Browsers sichtbar im Profil, bis der Betrieb den Namen zulässt (5.9, 7.1) | Mit der ersten Umgebung beobachten |
| `worker` erreicht die Push-Dienste nur, wenn der Cluster Verbindungen nach außen zulässt; die NetworkPolicies dazu fehlen wie alle anderen (7.1) | M5; erledigt: Ausgehend beschränken die NetworkPolicies nur `clamd` |
| Die Autoskalierung ist in keinem Cluster gelaufen: Lokal gibt es weder metrics-server noch einen Adapter für eigene Metriken. Geprüft ist, dass der Chart die Autoscaler rendert und ein Cluster sie annimmt, und für `worker` die Metrik selbst. Für `realtime` folgt das Ziel aus dem gemessenen Speicher je Verbindung (4.1, 5.8); welcher Rückstand je Pod für `worker` der richtige ist, ist nicht gemessen (7.1) | Erste Umgebung mit Observability-Stack |
| Ein Alarm, wenn der Rückstand der Jobs nicht abnimmt oder `nacho_jobs_waiting` fehlt (5.9) | M5, mit den Alarmregeln; erledigt (4.4) |
| „Kein Client aktiv“ ist für die E-Mail eine Näherung aus zwei Augenblicken; eine bearbeitete Nachricht benachrichtigt niemanden neu, auch wenn sie jetzt jemanden nennt (3.14) | Bei Bedarf |
| Mehrere Tabs stimmen sich nicht ab: Jeder ohne Fokus holt den Text und zeigt die Benachrichtigung, und der Browser lässt eine stehen (3.14) | Bei Bedarf |
| Benachrichtigungen ohne eigenes Bild und ohne Aktionen (antworten, als gelesen markieren); ein Ton | Nach v1 |
| Der Web-Client ruft die Routen von M4 im selben Release auf, in dem der Server sie bekommt, und die Migrationen ändern die Sicht auf die eigenen Konversationen in einem Schritt (5.1). Solange es kein Release gibt, läuft nie ein alter Stand neben dem neuen | Vor dem ersten Release; ab dann gilt die Regel für jede Änderung |

**Stand M3.** Umgesetzt und getestet: Threads mit eigener Spalte, Zusammenfassung an der Ausgangsnachricht, Folgen, Lesestand und der Ansicht „Threads“; Reactions mit Emoji-Auswahl und der Liste, wer reagiert hat; Mentions und Verweise auf Channels mit Auswahllisten, Hervorhebung und eigenem Zähler an Channel und Space; `@channel` und `@here` mit dem Schalter in den Einstellungen; Slash-Commands (`/me`, `/shrug`, `/dm`, `/join`, `/leave`, `/invite`, `/remove`, `/topic`, `/rename`, `/archive`, `/who`, `/away`, `/active`, `/help`); Tipp-Anzeige; Presence mit „abwesend“ von Hand; Suche nach Mitgliedern auf dem Server; Tastenkürzel mit eigener Belegung, Kürzel-Dialog und Schnellwechsler; verstellbare Spalten; Syntaxhervorhebung in Codeblöcken.

Bewusst nicht in M3, obwohl an anderer Stelle beschrieben:

| Thema | Kommt mit |
|---|---|
| `/mute`, `/unmute` und `/search` (3.10) | M4, mit Benachrichtigungen und Suche; erledigt |
| Benachrichtigungen über Mentions und neue Antworten in gefolgten Threads; bis dahin unterscheidet sich `@here` von `@channel` nicht (3.9, 3.14) | M4; erledigt |
| Der Zähler für Mentions folgt einer nachträglich bearbeiteten Nachricht erst beim nächsten Laden; eine Kennung, die jemand von Hand in einen Codeblock schreibt, zählt als Mention, weil der Server Markdown nicht deutet. Der Client setzt in Code keine ein; was Code ist, liest er mit dem Parser der Darstellung (5.12). Gelesen wird dabei der Text des Eingabefelds, mit Namen statt Kennungen: Trägt ein Name selbst einen Backtick, kann der gespeicherte Text anders zerfallen (3.9) | Bei Bedarf |
| Nennt eine Nachricht zwei Personen gleichen Namens, stehen beim Bearbeiten beide unter demselben Namen im Feld, und gespeichert wird für beide Stellen die erste (5.12) | Bei Bedarf |
| Ungelesene Antworten sind am Channel nicht markiert: Wer einem Thread nicht folgt, sieht sie nur an der Zahl unter der Ausgangsnachricht (3.8) | Bei Bedarf |
| Der Permalink einer Antwort hebt sie nur hervor, wenn sie unter den zuletzt geladenen des Threads steht; in sehr langen Threads öffnet er den Thread an seinem Ende | Bei Bedarf |
| Im Feld zum Bearbeiten einer Nachricht gibt es keine Auswahllisten: Neue Erwähnungen entstehen nur im Eingabefeld (5.12) | Bei Bedarf |
| Wer Mitglieder für einen Channel oder eine Direktnachricht auswählt, lädt weiter die Liste des Space; die Suche auf dem Server nutzen Eingabefeld und Schnellwechsler, und sie fragen je Tastendruck | M5, mit den Lasttests; erledigt: Auch die Auswahl sucht auf dem Server. Alle Suchen fragen weiter je Tastendruck, im Eimer `members` (5.7) |
| Eigene Tastenkürzel als Folge mehrerer Tasten; eigene Kürzel über Geräte hinweg (3.16) | Bei Bedarf |
| Unter 768 px ersetzt der Thread die Konversation: Wer ihn öffnet, verliert dort die Leseposition und eine angefangene Bearbeitung, und der Wechsel über 768 px baut die Ansicht neu auf. Die Konversation nur zu verstecken, meldete Ungesehenes als gelesen (3.16) | Bei Bedarf; für Smartphones ist v1 nicht optimiert |
| Gemerkte Spaltenbreiten gelten als Anteil der Fläche, nicht in Pixeln: In einem deutlich breiteren Fenster ist die Seitenleiste breiter als eingestellt (3.16) | Bei Bedarf |
| Scheitert der Abruf der Liste der Commands, trägt ein Command Kennungen statt Namen, auch wenn er keine kennt (`/topic`, 3.10); solange die Liste lädt, wartet er auf sie | Bei Bedarf |
| Der Parser der Darstellung hat keine Zeitgrenze: Für einzelne, mit Absicht gebaute Texte (Tausende Listenzeichen, Sterne oder Klammern in einer Zeile) braucht er bei 10 000 Zeichen 0,3 bis 1 Sekunde je Gerät, bevor die Nachricht dasteht, dargestellt oder als Text (3.7). Gemerkt wird nur, ob sie sich darstellen lässt. Eine Zeitgrenze braucht den Parser in einem Worker | M5, mit der Härtung; erledigt: ein Worker mit Zeitgrenze (3.7, 5.12) |
| Die Datenbank des Charts läuft mit der Sortierfolge C (die Vorgabe von CloudNativePG; der Chart setzt keine andere). Listen nach Namen (Mitglieder, Spaces, Channels) ordnet der Server deshalb nach Codepunkten: Namen, die mit einem Umlaut beginnen, stehen hinter z. `lower()` faltet dort nur ASCII: Die Mitgliedersuche gibt die Sortierfolge deshalb eigens an (`pg_c_utf8`), der Vergleich von E-Mail-Adressen nicht, sodass sich zwei Adressen nur in einem Großbuchstaben außerhalb von ASCII unterscheiden können. Die Integrationstests laufen seit M3 mit derselben Sortierfolge wie der Chart | M5, mit einer ICU-Sortierfolge für Namen; erledigt (5.6) |
| Sich von Hand abwesend zu melden nimmt die Sperre des Space und lässt alle Tabs des Accounts Spaces und Zähler neu laden, wie eine Änderung der Mitgliedschaft (3.13). Die Lasttests (4.1) messen das nicht | Bei Bedarf |
| Emoji in Hauttönen; eigene Emoji eines Space (1.2) | Nach v1 |
| Ein Verweis auf einen privaten Channel, dem man nicht angehört, steht als „unbekannter Channel“ da; der Client fragt dafür einmal vergeblich den Server | Bei Bedarf |
| Der Name im Tipp-Signal kann bis zu fünf Minuten alt sein; `threads.changed` geht an jedes Mitglied, das dem Thread folgt, einzeln (5.8). Die Lasttests (4.1) messen beides nicht | Bei Bedarf |
| NATS begrenzt den Speicher der Presence auf 256 MiB je Knoten, seine Container haben im Chart aber weder Anforderung noch Grenze für Arbeitsspeicher und CPU (7.1) | M5, mit der Härtung; erledigt |
| Reactions, Slash-Commands und die Mitgliedersuche haben wie das Senden noch keine Bremse (5.7) | M5, mit den Rate Limits; erledigt |
| Wer eine Konversation verlässt, behält seine Zeilen in `thread_subscriptions`: Sie zählen und benachrichtigen nicht, werden aber erst mit der Konversation gelöscht (3.8) | M5, mit Export und Löschung; erledigt für den, der den Space verlässt. Wer nur einen Channel verlässt, behält sie |
| JetStream mit drei Knoten ist nur in Containern geprüft, nirgends ausgerollt; bei 10 000 Verbindungen scheiterte lokal mit einem Knoten kein Schreib- und kein Lesevorgang der Presence (4.1, 5.8) | Erste Umgebung |
| Dieselbe Reaction mit und ohne Variantenselektor (❤ und ❤️) zählt als zwei: Der Server vergleicht die Zeichenfolge, wie sie ankommt (3.9) | Bei Bedarf |
| Die Migration für M3 ändert `messages` in einem Schritt statt nach Expand/Contract (5.1): Ein Pod mit dem Stand von M2 zeigte daneben Antworten im Verlauf der Konversation. Solange es kein Release gibt, läuft nie ein alter Stand neben dem neuen | Vor dem ersten Release; ab dann gilt die Regel für jede Migration |

**Stand M2.** Umgesetzt und getestet: Channels (öffentlich, privat, Standard- und Haupt-Channel; anlegen, stöbern, beitreten, umbenennen, Thema und Beschreibung, archivieren, löschen, Mitglieder hinzufügen und entfernen, verlassen); Direktnachrichten mit bis zu acht Personen; Nachrichten mit Markdown, Bearbeiten, Löschen, Permalink, Entwurf und Senden ohne Doppel; Verlauf mit Nachladen in beide Richtungen; Lesestand über Geräte, Trennlinie „Neu“, als ungelesen markieren, Zähler in Seitenleiste und Space-Switcher; Events für Nachrichten, Konversationen, Lesestand, Mitglieder, Einstellungen und Mitgliedschaften; der Aufruf zum Start; die zuletzt geöffnete Konversation je Space; Autoskalierung für `api` und `realtime` im Chart; gestaffeltes Trennen, wenn ein `realtime`-Pod endet.

Bewusst nicht in M2, obwohl an anderer Stelle beschrieben:

| Thema | Kommt mit |
|---|---|
| Emoji-Auswahl und Syntaxhervorhebung in Codeblöcken (3.7) | M3; erledigt |
| Tastenkürzel, Kürzel-Dialog und Schnellwechsler; verstellbare Spaltenbreiten (3.16) | M3; erledigt |
| Zähler für Mentions im Space-Switcher; der Schalter „wer `@channel` verwenden darf“ (3.2, 3.15) | M3; erledigt |
| Suche nach Mitgliedern auf dem Server: Wer Mitglieder auswählt (Channel, Direktnachricht), lädt bisher die ganze Liste des Space | M3 für Eingabefeld und Schnellwechsler, M5 für die Auswahl von Mitgliedern; erledigt |
| Der Name eines Mitglieds an schon geladenen Nachrichten folgt einer Umbenennung erst beim nächsten Laden; Events für Einladungen gibt es nicht, ihre Listen laden beim Öffnen (5.8) | Bei Bedarf |
| Wird ein gelöschter Space wiederhergestellt, erfahren es nur die Tabs der Person, die ihn zurückholt; alle anderen beim nächsten Laden (5.8) | Bei Bedarf |
| Bremse gegen zu häufiges Senden; Obergrenze für Channels je Space (3.5, 3.7, 5.7) | M5, mit den Rate Limits; erledigt |
| Der Verlauf einer Konversation bleibt im Browser, soweit er geladen wurde; bei sehr langem Zurückblättern wächst der Speicher. Die Lasttests (4.1) messen den Server, nicht den Browser | Bei Bedarf |
| `worker` skaliert nicht von selbst (7.1) | M4, mit den Jobs, die Last machen; erledigt |
| Alarm, wenn die Warteschlange einen Job aufgibt, etwa `conversation_purge` (5.9) | M5, mit den Alarmregeln; erledigt (4.4) |
| Ob Owner private Channels verwalten können, ohne sie zu lesen (3.5, 10) | Offene Entscheidung |
| Antworten in Threads und der Zähler für Ungelesenes: Bisher ist ungelesen, was nach dem Lesestand in der Konversation steht (3.13) | M3; erledigt: Antworten zählen nicht am Channel, gefolgte Threads zählen eigens (3.8) |

**Stand M1.** Umgesetzt und getestet: Profil mit Name und Sprache, der Name beim ersten Login; Spaces anlegen, ändern, löschen und wiederherstellen; Space-Switcher; Mitglieder mit Rollen, mehrere Owner, deaktivieren, entfernen, verlassen; Einladungen per E-Mail und per Link; Hinweise an Owner; Row-Level Security mit Tests, die jede Operation an einem Space aus Sicht von Außenstehenden prüfen; Captcha vor der Registrierung; Abmeldung durch Keycloak über den Rückkanal; Texte der Keycloak-Seiten und -E-Mails in beiden Sprachen.

Bewusst nicht in M1, obwohl an anderer Stelle beschrieben:

| Thema | Kommt mit |
|---|---|
| Google und Microsoft mit echten Zugangsdaten: im Chart vorbereitet und abgeschaltet; geprüft ist nur der Weg durch Keycloak mit einem Stellvertreter (5.3, 10) | Erste Umgebung mit öffentlicher Adresse; M5 hat keine (Stand M5) |
| Avatar des Accounts und Icon des Space als Bild; bis dahin Initialen und ein Emoji oder Kürzel (3.1, 3.2) | M4, mit den Dateien; erledigt, ohne die Überschreibung je Space (Stand M4) |
| Zähler für Ungelesenes und Mentions im Space-Switcher (3.2) | M2 und M3; erledigt |
| Zuletzt geöffnete Konversation je Space (3.2) | M2; erledigt |
| Standard-Channels und die Einstellungen dazu; die Schalter „wer Channels anlegen darf“ und „wer `@channel` verwenden darf“ kennt die API schon, die Oberfläche zeigt sie erst, wenn sie etwas bewirken (3.3, 3.15) | M2 und M3; erledigt |
| Der eine Aufruf, mit dem der Client beim Start alles Nötige lädt (5.12): Bisher sind es Account und Spaces in zwei Aufrufen | M2; erledigt |
| Aufbewahrung des Audit-Protokolls über die endgültige Löschung eines Space hinaus (5.6) | M5, mit Export und Löschung; entschieden: Es geht mit dem Space, der Export nimmt es mit |
| Events an verbundene Clients, wenn sich Mitglieder, Rollen oder Einstellungen ändern (5.8): Bis dahin sieht ein zweiter Tab die Änderung beim nächsten Laden | M2; erledigt |
| Account löschen (3.1, 5.3) | M5, mit Export und Löschung; erledigt |
| Rate Limit je IP-Adresse vor Login und Registrierung (5.7) | M5; erledigt |
| Oberfläche für das Audit-Protokoll (3.15) | Nach v1 |

**Stand M0.** Umgesetzt und getestet: Registrierung mit bestätigter E-Mail-Adresse, Anmeldung, Abmeldung in allen Tabs und bei Keycloak, die Echtzeit-Verbindung mit ihrem ersten Event, die Bereinigung abgelaufener Sessions als erster Job, CI mit Prüfung, Integrationstests und Browser-Tests im kind-Cluster.

Bewusst nicht in M0, obwohl an anderer Stelle beschrieben:

| Thema | Kommt mit |
|---|---|
| Google und Microsoft, Captcha, Name beim ersten Login, Texte der übrigen Keycloak-Seiten und E-Mails, Abmeldung durch Keycloak über den Rückkanal, Identity Provider an der Session (5.3) | M1; erledigt bis auf die Prüfung von Google und Microsoft mit echten Zugangsdaten |
| Row-Level Security und Tests der Mandantentrennung (5.5) | M1; erledigt |
| Autoskalierung (7.1); gestaffeltes Trennen der Verbindungen, wenn ein `realtime`-Pod endet (5.8): Bisher fordert er alle zugleich zum Neuverbinden auf, und nur die Clients streuen | M2 und M4; erledigt |
| Dateien des Clients über ein Release hinweg: Im Rollout liefert jeder `api`-Pod nur die seines eigenen Builds; eine Anfrage, die beim anderen landet, geht ins Leere (4.1) | Vor dem zweiten Release |
| Bucket und Hostname für Dateien (5.10, 7.1) | M4; erledigt |
| NetworkPolicies, Pod Security „restricted“ am Namespace, Rate Limits am Ingress, Traces, Sicherung mit `task test:restore`, Secrets über External Secrets (4.2, 7.1, 7.4) | M5; erledigt |
| Keycloak schreibt gescheiterte Anmeldungen und Registrierungen mit E-Mail- und IP-Adresse ins Log seiner Pods. Dorthin gehören sie nicht; sie stehen ohnehin 30 Tage in seiner Datenbank (5.3) | M5, mit den Alarmregeln, die diese Ereignisse dann als Zahlen brauchen; erledigt |
| Tilt (7.2) | Offen; `task deploy` deckt den Bedarf bisher |

## 10. Offene Entscheidungen

Keine dieser Fragen hält M0 bis M4 auf; alle müssen bis M5 beantwortet sein.

| # | Frage | Meine Empfehlung |
|---|---|---|
| 1 | Wohin geht die Kopie der Sicherungen außerhalb des Clusters (7.4)? | Ein S3-Dienst bei einem anderen Anbieter oder an einem anderen Standort in der EU, mit Objektsperre; spätestens zu M5. Der Weg dorthin steht im Chart (`backup.offsite`) und ist lokal geprobt; es fehlt nur das Ziel |
| 2 | Ist RustFS für den Objektspeicher in Produktion reif genug (Betrieb über mehrere Knoten, Ausfall eines Knotens)? | Ja, als Verbund aus mindestens vier Pods (Vorschlag, M5; `objectStore.replicas: 4`, 7.1). Geprüft mit RustFS 1.0.7 und vier Knoten mit je einem Laufwerk (`task test:object-store-failover`): Ist ein Knoten abgeschossen oder eingefroren, gehen Lesen, Schreiben mit `If-None-Match`, Auflisten und Löschen ohne Verzögerung weiter. Was er verpasst hat, auch ein Löschen, holt er nach seiner Rückkehr in Sekunden von selbst nach; ein Knoten mit leerem Laufwerk war nach 5 Sekunden wieder vollständig. Fehlen zwei von vier, liest der Verbund weiter und lehnt Schreiben mit `503` ab, ohne Reste. Im lokalen Cluster ebenso: Die Tests der Dateien laufen mit drei von vier Pods, und der vierte holt nach seiner Rückkehr in 10 Sekunden nach. Ein einzelner Pod übersteht den Ausfall seines Knotens dagegen nicht: Den Pod eines StatefulSet auf einem ausgefallenen Knoten ersetzt Kubernetes erst, wenn jemand den Knoten als außer Betrieb markiert oder entfernt; bis dahin fehlt der Speicher. Nicht geprüft sind große Datenmengen beim Nachholen, eine defekte echte Platte und ein Upgrade von RustFS im laufenden Verbund. Alternativen bleiben Garage, SeaweedFS und Ceph oder ein S3-Dienst außerhalb des Charts |
| 3 | Unter welcher Domain läuft Nacho? | Bis dahin der Platzhalter `nacho.example` |
| 4 | Anmeldung über Google und Microsoft: Wer legt die Anwendungen bei beiden Anbietern an, und unter welchem Konto? | Sobald es eine Umgebung mit öffentlicher Adresse gibt. Der Weg durch Keycloak ist lokal mit einem Stellvertreter geprüft (5.3). Dort bleibt zu prüfen, was an den Anbietern selbst hängt: ob Google und Microsoft den Namen und die Adresse so liefern, wie Keycloak sie erwartet, ob Google je eine Adresse als unbestätigt meldet, welche Konten bei Microsoft zugelassen sind (nur Organisationen oder auch private) und ob die Rücksprungadressen bei beiden angenommen werden |
| 5 | Sollen Owner private Channels verwalten können, denen sie nicht angehören? Bisher gibt es einen privaten Channel für sie nicht (3.3). Die Folgen stehen in 3.5: Ein privater Channel, dessen einziges Mitglied deaktiviert ist, bleibt samt Name bestehen; wer das letzte Mitglied aus dem Space entfernt, löscht den Channel, ohne von ihm zu wissen | Bei der Unsichtbarkeit bleiben: Sie ist das Versprechen eines privaten Channels. Für die Verwaltung genügt eine Liste für Owner mit Name und Mitgliederzahl, ohne Inhalt, aus der sich ein verwaister Channel löschen lässt; als Teil der Space-Verwaltung nach v1 |
