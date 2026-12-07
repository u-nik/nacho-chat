# Web-Client: AGENTS.md

Dieser Leitfaden gilt für alle Änderungen unter `apps/web/`. Die Regeln in `../../AGENTS.md` gelten zusätzlich. Pfade
in diesem Dokument sind relativ zu `apps/web/`, sofern nicht anders angegeben. Bestehende Versionen und Muster
beibehalten; neue Bibliotheken nur einführen, wenn die vorhandenen und die Plattform den Bedarf nicht decken.

Vorbild ist `apps/frontend/AGENTS.md` aus `storelogix-v2-poc`. Was hier anders ist und warum, steht in
`../../docs/specification.md`, Abschnitt 5.12.

Stand: Die Meilensteine M0 bis M4 sind umgesetzt: Anmeldung, API-Client, Echtzeit-Verbindung und Design-System,
das Grundgerüst mit Space-Leiste und Seitenleiste, Spaces, Mitglieder, Einladungen, Einstellungen und Profil, dazu der
Chat: der eine Aufruf beim Start, Channels (anlegen, durchstöbern, verwalten, verlassen, löschen), Direktnachrichten,
der virtualisierte Verlauf, das Eingabefeld mit Entwurf, Senden, Bearbeiten und Löschen, Lesestände und Zähler sowie
die Events dazu; seit M3 Threads in einer eigenen Spalte, Reactions mit Emoji-Auswahl, Mentions und Slash-Commands
mit Auswahllisten im Eingabefeld, Tipp-Anzeige, Presence, Tastenkürzel mit Kürzel-Dialog, der Schnellwechsler,
verstellbare Spalten und Syntaxhervorhebung; seit M4 Dateien mit Upload, Prüfstatus und Vorschaubild, die Suche,
Benachrichtigungen im Browser und über Web Push mit dem Service Worker `public/sw.js`, die Stufe je Konversation und
Bilder als Avatar und Icon. Es gibt `sonner` mit `meta.errorToast`, `alert(...)` aus `src/lib/alertdialog.ts` und die
Bausteine Dialog, AlertDialog, DropdownMenu, Popover, Command, Resizable, Switch, Checkbox, Textarea und
NativeSelect. Dieses Dokument beschreibt das Ziel. Was es nennt, aber bis M4 niemand braucht, fehlt im Code:
`src/components/motion/` und Sheet. Wer eines davon als Erster braucht, führt es ein und verlässt sich nicht darauf,
dass es schon wirkt.

## Komponenten

Die Grundbausteine in `src/components/ui/` kommen aus shadcn (`npx shadcn@latest add <name>`) und gehören danach dem
Repository, zusammen mit dem Theme in `src/globals.css` und `cn` in `src/lib/utils.ts`.

- Vorhandene Bausteine und ihre Varianten verwenden, statt gleichartige Controls neu zu bauen. Fehlt eine Variante,
  wird sie am Baustein ergänzt, nicht an der Aufrufstelle nachgebaut.
- Eine Änderung an einem Grundbaustein wirkt überall; der PR zeigt sie mit Screenshots vorher und nachher.
- Fachliches (Rollen, Status, API-Typen, Texte) gehört nicht in `src/components/ui/`, sondern in einen Wrapper
  außerhalb, der den Grundbaustein nutzt.
- Es gibt keine eigene Registry, solange Nacho nur dieses eine Frontend hat. Mit dem zweiten ziehen Bausteine, Theme
  und `cn` in eine Registry um, und dieser Abschnitt übernimmt die Regel aus Storelogix: Änderung zuerst dort.

## Stack und Bibliotheken

- React 19 und TypeScript im Strict-Modus, gebaut mit Vite zu statischen Dateien. Es gibt keinen Node-Server: Die
  Go-Rolle `api` liefert `index.html` aus, meldet an, hält die Session und beantwortet alle Aufrufe.
- Routen liegen als Dateien in `src/routes/` (TanStack Router). Suchparameter sind typisiert und werden nur über den
  Router gelesen und gesetzt, nie über `window.location`.
- Verlinkt wird nur über den Router (`Link`, `navigate` mit typisierten Routen). Kein Code setzt `/s/<slug>/…` oder
  einen Hostnamen von Hand zusammen, und den aktuellen Space liefert genau ein Hook: Spaces sollen später unter
  Subdomains oder eigenen Domains laufen können (`../../docs/specification.md`, Abschnitt 5.13). Permalinks zum
  Kopieren liefert die API.
- Anmeldung: Der Browser hält kein Token. `api` setzt ein Session-Cookie; eine 401 führt einmal zu `/auth/login`.
  Schreibende Aufrufe tragen den CSRF-Header, den der API-Client setzt. Kein `keycloak-js`, kein Token in
  `localStorage` oder im Speicher. Die angemeldete Person kommt aus `useSignedInAccount`.
- `@tanstack/react-query` verwaltet Serverdaten. Query-Client und Provider liegen in `src/lib/queries/client.ts` und
  `src/components/layout/providers.tsx`.
- Der Start lädt in einem Aufruf, was die Oberfläche zuerst braucht (Account, Spaces mit Zählern, Konversationen des
  aktiven Space), und füllt damit den Cache unter denselben Query-Keys, die die Komponenten verwenden. Routen laden
  ihre Daten im `loader` mit `ensureQueryData` vor.
- Echtzeit: `src/lib/realtime/` hält die eine WebSocket-Verbindung des Tabs. Nur dort werden Events gelesen und in den
  React-Query-Cache geschrieben (`setQueryData`, sonst invalidieren). Komponenten öffnen keine Verbindung, lesen keine
  Frames und kennen keine Event-Namen. Unbekannte Event-Typen und zusätzliche Felder werden ignoriert, damit alte
  Tabs neue Server überstehen.
- Nach jedem Neuaufbau der Verbindung und bei einer Lücke in den Sequenznummern werden die Konversationsliste und der
  sichtbare Verlauf neu geladen. Das ersetzt `refetchOnWindowFocus`, das für alle Abfragen aus ist. Abfragen, die
  nichts vom Server holen (Syntaxhervorhebung, Emoji-Daten), stehen in `LOCAL` in `src/lib/realtime/cache.ts` und
  laden dabei nicht neu.
- Ein Stand, an dem eine Ansicht beim Öffnen etwas festmacht (der Lesestand eines Threads für den Trenner „Neu“),
  wird bei einem Event verworfen, wenn ihn gerade niemand zeigt, nicht nur als veraltet markiert: Eine Ansicht mit
  `useSuspenseQuery` zeigte sonst zuerst den alten.
- Flüchtiger Zustand (Tipp-Anzeige, Presence, Verbindungsstatus) liegt in zustand-Stores unter `src/lib/realtime/`,
  nicht im Query-Cache. Was ein Event nicht widerruft, verfällt dort von selbst: Der Server sagt nicht, dass er über
  jemanden nichts mehr weiß. Die Regel dafür ist eine reine Funktion in `src/lib/` mit Unit-Test (`typing.ts`,
  `presence.ts`), der Store stellt nur den Wecker.
- Was der Client über die Verbindung meldet, sendet nur `src/lib/realtime/signals.ts`. Es bündelt und drosselt jede
  Meldung (`FOCUS_SIGNAL_*`, `PRESENCE_WATCH_PACE_MS` in `src/constants/chat.ts`), sodass keine Bedienung, auch kein
  gehaltenes Tastenkürzel, an die Grenze der Verbindung kommt (`docs/specification.md` 5.8). Ein neues Signal
  bekommt dort seine Rate und einen Unit-Test, der sie nachzählt.
- Der Verlauf ist eine `useInfiniteQuery` je Konversation, dargestellt mit `@tanstack/react-virtual`. Beim Nachladen
  nach oben bleibt die Leseposition stehen; am unteren Ende folgt die Ansicht neuen Nachrichten, sonst erscheint ein
  Hinweis „Neue Nachrichten“.
- Was aus dem Virtualizer oder aus dem DOM gelesen wird (etwa „am Ende“, der sichtbare Bereich, eine Rollposition),
  ist keine Abhängigkeit eines Effekts: React erfährt von einer Änderung dort nichts, der Effekt liefe mit dem alten
  Wert oder gar nicht. Solche Werte kommen im Rollen- oder Mess-Handler in React-State (`useState`) und stehen erst
  von dort aus in Abhängigkeitslisten.
- Senden ist optimistisch: Die Nachricht steht sofort mit ihrer Client-ID im Cache und wird durch Antwort oder Event
  ersetzt, je nachdem, was zuerst eintrifft. Ein Fehlschlag bleibt sichtbar an der Nachricht, mit erneutem Versuch.
- Dateien am Eingabefeld liegen im zustand-Store `src/lib/attachment-store.ts`, je Eingabefeld; die Regeln dazu
  (was angenommen wird, wie ein Upload fortschreitet, wann gesendet werden darf) sind reine Funktionen in
  `src/lib/attachments.ts`. Ein Upload läuft weiter, wenn die Person die Konversation wechselt: Er schreibt deshalb
  nur in den Store, nie in den Zustand einer Komponente. Bilder und Downloads zeigen auf die Adresse, die die API an
  der Datei nennt (`url`), nie auf eine des Objektspeichers: Die API prüft bei jedem Abruf, wer fragt, und leitet
  dann weiter. Dateien halten das Neuladen auf einen neuen Build auf; vorher verwirft `dropOrphanedAttachments`
  (`src/lib/queries/attachments.ts`) die an Konversationen, die kein Eingabefeld mehr haben, und bricht ihre Uploads ab.
- Avatar und Icon eines Space zeigen `Avatar` und `SpaceIcon` mit der Adresse, die die API nennt (`avatarUrl`,
  `iconUrl`); ohne Bild oder wenn es nicht lädt, stehen Initialen oder Emoji. Ein gewähltes Bild rechnet
  `preparePicture` aus `src/lib/picture.ts` vorher zum Quadrat um; geschickt wird es mit `pictureBody` über `$api`.
- Tastenkürzel laufen über `@tanstack/react-hotkeys`: alle stehen mit Namen und Gruppe in `src/constants/hotkeys.ts`,
  Komponenten binden sie mit `useHotkey(HOTKEYS.…)` und zeigen sie mit `useHotkeyLabel`. Kein eigener
  `keydown`-Listener für Tastenkürzel; ausgenommen sind Pfeiltasten in Listen und die Tasten des Eingabefelds (Enter,
  Umschalt+Enter, Auswahllisten). Der Kürzel-Dialog zeigt alle und nimmt eigene auf. Jede Ebene, die den Fokus nimmt,
  öffnet über `HotkeyScope` einen eigenen Geltungsbereich (eingebaut in `Dialog`, `AlertDialog`,
  `DropdownMenuContent` und `PopoverContent`): Kürzel, die in ihr wirken sollen, bindet eine Komponente in ihrem
  Inneren. Ein Popover, das neben einem Textfeld nur mitläuft, schaltet das mit `keepsHotkeys={false}` ab.
- Eine eigene Belegung braucht Strg oder Meta; Alt genügt nur mit einer Taste, die nichts schreibt (`needsModifier`
  in `src/lib/shortcuts.ts`). Angenommen wird nur, was `findConflicts` frei meldet; das gilt auch für die Vorgabe beim
  Zurücksetzen, denn `resetCustomHotkey` prüft selbst nichts. Die Aufnahme fängt die Tasten am Dokument ab (Tab und
  Umschalt+Tab beenden sie, die Rücktaste entfernt die Belegung): Was währenddessen per Tastatur bedienbar bleiben
  soll, erkennt `validate` am Ziel des Ereignisses.
- Wer per Tastatur zu einer Konversation wechselt, ruft davor `requestComposerFocus` aus `src/lib/composer-focus.ts`:
  Ihr Eingabefeld nimmt den Fokus, sobald es steht. Ein Dialog, der dabei offen war, gibt den Fokus beim Schließen mit
  `grantComposerFocus` weiter, statt ihn zurückzuholen. Ebenso meldet sich das Suchfeld der offenen Suche bei
  `src/lib/search-focus.ts` an: Das Kürzel zur Suche führt dann in das Feld, statt die Suche leer neu zu öffnen.
- Verschwindet das Element mit dem Fokus, fällt er nicht an den Anfang des Dokuments. Eine Liste, aus der Zeilen
  verschwinden, und eine Ansicht, deren Fehleranzeige beim neuen Versuch dem Laden weicht, stehen in `FocusKeeper`
  (`keepFocusIn` aus `src/lib/focus.ts`): Der Fokus geht an dieselbe Stelle der nächsten Zeile oder an das, was nach
  dem Laden dasteht. `Dialog` und `AlertDialog` geben ihn beim Schließen an das Element zurück, das ihn vorher hatte,
  auch wenn ein Zustand sie geöffnet hat, bei einem Menüeintrag an die Schaltfläche des Menüs.
- `openapi-typescript` erzeugt aus `../server/openapi/openapi.yaml` die Datei `src/lib/api/schema.ts`
  (`npm run api:generate`), `scripts/api-error-codes.mjs` daneben `src/lib/api/error-codes.ts`. Beide werden nie von
  Hand geändert, Biome ignoriert sie. `npm run api:check` schlägt fehl, sobald sie nicht mehr zur Beschreibung passen.
  Die Typen der WebSocket-Events kommen aus derselben Datei.
- `openapi-fetch` stellt in `src/lib/api/client.ts` den einzigen API-Client `api` bereit; `openapi-react-query` baut
  darauf `$api` auf. Sein `fetch` setzt den CSRF-Header und liest den Körper selbst: Ist die Antwort samt Körper
  nach `REQUEST_TIMEOUT_MS` nicht da, heißt der Fehler `timeout`, reißt sie ab, `network`, vor wie nach den Headern
  (nur die Exporte übergeben `streamedRequest`: Ihr Körper kommt nach und nach, und die Frist gilt bis zu den
  Headern). Aus jeder Fehlerantwort macht er einen `ApiError` (`code`, `error`, `requestId`, `fields`, `status`).
  Keine eigenen `fetch`-Aufrufe, keine handgeschriebenen Pfade, Parameter- oder Antworttypen. Ausnahme ist der
  Upload an die signierte URL des Objektspeichers in `src/lib/files.ts`.
- Nachrichten rendert `react-markdown` mit `remark-gfm`, ohne HTML und nur mit den Elementen der erlaubten Teilmenge.
  Welche Syntax der Parser liest, steht in `src/lib/markdown-syntax.ts`. Wer wissen muss, wo in einem Text Code steht,
  fragt dort `codeRanges` (derselbe Parser, dieselbe Syntax) und deutet Zäune und Backticks nie selbst. Vor der
  Darstellung steht `readMarkdown`: Ein Text, dessen Baum zu tief reicht oder an dem der Parser scheitert, wird als
  Text gezeigt und nie an `react-markdown` gegeben, denn dessen Weg zum Element ist rekursiv und scheitert an fremdem
  Text, der mit Absicht verschachtelt.
  Texte über `MARKDOWN_SYNC_LENGTH` liest die Seite nie selbst, denn ein gebauter kostet dort Sekunden. Die
  Darstellung fragt `src/lib/markdown-reader.ts`, der sie einem Worker mit Zeitgrenze gibt (`useMarkdownReading`);
  bis zu seinem Urteil steht der Text als Text da. Zusammenfassungen von Texten anderer, etwa Listen von Threads
  oder Benachrichtigungen, fragen `knownCodeRanges` statt `codeRanges`: Was dort noch niemand gelesen hat, gilt als
  ohne Code. `codeRanges` bleibt dem, was einen Text zurück zum Server schickt (Bearbeiten, Senden).
  Mentions und Channel-Verweise sind IDs im Text und werden beim Rendern aufgelöst. Links öffnen in einem neuen Tab
  mit `rel="noopener noreferrer"`. `shiki` wird erst geladen, wenn ein Codeblock sichtbar ist (`import()` in
  `src/lib/highlight.ts`, je Sprache eine Datei); seine Farben sind die Tokens `--code-*` und kommen als Stil am
  Element an, nie als `<style>` oder HTML.
- Das Eingabefeld ist ein Textfeld mit Markdown. `@`, `#`, `/` und `:` öffnen Auswahllisten (`cmdk`). Slash-Commands
  kommen vom Server und werden über die API ausgeführt, nie im Client nachgebaut. Solange eine Eingabemethode (IME)
  ein Zeichen zusammensetzt, gehören ihr alle Tasten: Jeder `keydown`-Handler eines Textfelds, der Enter, Escape oder
  Pfeiltasten deutet, fragt zuerst `isComposing` aus `src/lib/composer.ts`.
- `cmdk` nur über `src/components/ui/command.tsx`: Dort ist `vimBindings` aus, weil Strg mit J, K, N und P sonst die
  Tastenkürzel der Anwendung abfängt. Eine Liste bekommt ihren Namen über die Prop `label` an `CommandList`;
  `aria-label` und `id` setzt cmdk selbst und überschreibt, was man ihm mitgibt. Wer die Liste von außen benennt
  (`aria-controls`, `aria-activedescendant`), liest ihre `id` deshalb aus dem Element.
- Im Eingabefeld stehen Namen, im gespeicherten Text Kennungen (`<@…>`, `<#…>`). Übersetzt wird nur in
  `src/lib/mentions.ts` (`encodeMentions`, `decodeMentions`); keine Komponente baut oder liest Kennungen selbst.
  Dargestellt werden sie über das Markdown-Plugin `markMentions` und die Komponente `Mention`. In Code wird nicht
  übersetzt (`codeRanges` aus `src/lib/markdown-syntax.ts`), und einem Command, dessen Argumente keine Mentions kennen, geht der getippte Text hinaus
  (`commandText`).
- Eine Liste, deren Treffer der Server sucht, zeigt beim Weitertippen die vorigen Treffer weiter
  (`keepPreviousData`), aber nur, soweit sie noch zum Getippten passen (`stillMatching`): Enter darf nichts einsetzen,
  was mit dem Getippten nichts zu tun hat.
- Verstellbare Spalten kommen aus `src/components/ui/resizable.tsx` mit `usePanelLayout`. Die Bibliothek setzt die
  `id` einer Spalte auch als `data-testid`: Sie endet deshalb auf `-column` und gleicht keiner eigenen Kennung.
- Texte stehen in `src/messages/<sprache>.ts` als typisierte Objekte; jede Sprache muss denselben Typ erfüllen, sonst
  schlägt `typecheck` fehl. Komponenten enthalten keine festen Anzeigetexte. Mehrzahl, Zahlen, Datum und Listen
  formatiert `Intl`. Keine i18n-Bibliothek, solange Übersetzungen im Repository gepflegt werden.
- Tailwind CSS 4 und `src/globals.css` bilden das Styling. Icons kommen aus `lucide-react`, Benachrichtigungen aus
  `sonner`, Validierung aus `zod`, immer als `import * as z from "@/lib/schema"`: Das Modul schaltet die Probe auf
  eval ab, die der Browser sonst als Verletzung der CSP meldet. Biome verbietet den direkten Import.
  `motion` nur über die Bausteine in `src/components/motion/`, `useReducedMotion` beachten.
- `api` gibt jedem HTML-Dokument eine Nonce und die Content-Security-Policy. Der Browser verbindet sich nur mit der
  eigenen Origin und dem Objektspeicher; ein neues Ziel wird im Server freigegeben, nicht durch Lockern der Policy.
  eval ist verboten. Große Bibliotheken, die nur eine Ansicht braucht, werden mit `import()` nachgeladen.
- Öffentliche Laufzeitwerte rendert `api` als JSON in `<script id="public-config" type="application/json">`.
  `src/lib/public-config.ts` ist die einzige Lesestelle. Keine `VITE_*`-Variablen für Werte, die sich je Umgebung
  unterscheiden: Ein Image dient jeder Instanz. Niemals Secrets dort ablegen.
- Neue Versionen lädt der Browser selbst nach: Meldet die WebSocket-Verbindung oder `GET /api/version` einen anderen
  Build, lädt die Seite neu, aber nie bei nicht leerem Eingabefeld, laufenden Mutationen oder Uploads, offenen
  Dialogen oder fokussiertem Eingabefeld. Höchstens ein automatischer Reload in 30 Minuten, damit gemischte Pods im
  Rollout keine Schleife auslösen.
- Web Push läuft über einen Service Worker in `public/sw.js`. Er zeigt nur Benachrichtigungen an und öffnet die
  Anwendung; er puffert keine Anwendungsdaten und beantwortet keinen Abruf der Seite. Er ist reines JavaScript ohne
  Build-Schritt und ohne Importe; was er zeigt, fragt er bei der API (`docs/specification.md` 3.14). Mit ihm und mit
  den Benachrichtigungen des Browsers (`Notification`, `PushManager`) spricht nur `src/lib/browser-notifications.ts`;
  die Regeln dazu (wann zeigen, wann anmelden) stehen ohne Browser in `src/lib/notifications.ts`. Die Gestalt einer
  Benachrichtigung (`tag`, `data`) ist in Seite und Worker dieselbe; wer sie an einer Stelle ändert, ändert beide.
  Die Seite sagt dem Worker dreierlei (`WorkerNotice`: wovon sie gehört hat, wer angemeldet ist, die Abmeldung); er
  fragt sie eines (`WorkerRequest`: eine Nachricht öffnen), und sie öffnet erst auf sein Wort. Sein Zustand sind
  Kennungen und Zeitpunkte von Benachrichtigungen, nie Inhalte; was er tut, tut er nacheinander (`inTurn`). Er
  ordnet nichts nach der Kennung der Nachricht: Benachrichtigungen entstehen nicht in dieser Reihenfolge.
- Was ein Tab im Hintergrund abruft, um eine Benachrichtigung zu zeigen, setzt `retry: false` und
  `networkMode: "always"`: Wiederholungen ruhen in einem verborgenen Tab, bis er wieder vorn ist, und der Abruf
  hinge so lange.
  Der Browser fragt nach der Erlaubnis nur auf einen Klick der Person.
- Biome formatiert und lintet nach `biome.json` (Regelsatz `recommended` inklusive React-Regeln). Ausnahmen stehen nur
  als `overrides` in `biome.json`, nie als `biome-ignore` im Code. Effekte, die nur auf einen Auslöser reagieren und
  dabei aktuelle Werte lesen, nutzen `useEffectEvent` statt unvollständiger Abhängigkeitslisten.

## Dateistruktur

- `src/routes/**`: Route und Zusammensetzung der Seite. Routen setzen ihren Inhalt direkt zusammen; keine zusätzlichen
  `XyzPage`- oder `XyzView`-Komponenten unter `components/`.
- Routen, URL-Segmente und Suchparameter sind immer englisch (`settings`, `members`, `?thread=`), auch wenn die
  Beschriftung deutsch ist.
- `src/components/<bereich>/`: sichtbare Komponenten nach Fachbereich, etwa `layout/`, `space/`, `sidebar/`,
  `conversation/`, `message/`, `composer/`, `thread/`, `search/`, `files/`, `settings/`. Grundbausteine liegen in
  `src/components/ui/`. Eine exportierte Komponente je Datei; Dateinamen sind kebab-case und passen zum
  Komponentennamen. Zustand und Abläufe stehen daneben in `use-<name>.ts`-Hooks; die Hauptkomponente setzt Hooks und
  Teilkomponenten zusammen.
- `src/types/<bereich>.ts`: Fachbereichstypen, exportiert über `src/types/index.ts`. Typen für API-Daten werden aus
  dem Schema abgeleitet (`Schema<"Name">`), nicht nachgebaut. `src/constants/<bereich>.ts`: Grenzwerte, Zuordnungen,
  feste Werte. Reine Logik ohne React liegt in `src/lib/`.
- `src/lib/api/`: `client.ts`, `errors.ts` (`ApiError`, Fehlerkatalog `ERROR_POLICIES`, `describeError`,
  `hasErrorCode`), die generierten `schema.ts` und `error-codes.ts`. Lesende Aufrufe liegen in
  `src/lib/queries/<bereich>.ts` als `<bereich>Queries` mit `queryOptions($api.queryOptions(methode, pfad, init))`.
  `<bereich>Keys` gibt es nur für Präfix-Keys zum Invalidieren. Schreibende Aufrufe nutzen
  `$api.useMutation(methode, pfad)` im Hook der Komponente. Komponenten verwenden keine selbst gebauten
  Query-Key-Arrays.
- `tests/unit/*.mjs`: Unit-Tests mit `node --test`. Node lädt dafür die TypeScript-Module direkt, ohne Bundler:
  Was ein Unit-Test lädt, liegt in `src/lib/` oder `src/constants/`, kommt ohne React, ohne `@/`-Alias und ohne
  Browser-Globals beim Laden aus und importiert seine Nachbarn relativ mit der Endung `.ts`.
  Braucht ein Test den Cache selbst, legt er einen `QueryClient` aus `@tanstack/react-query` an
  (`tests/unit/changes.test.mjs`); das geprüfte Modul importiert von dort nur Typen. Einzige Ausnahme vom Ort ist
  `tests/unit/sw.test.mjs`: Der Service Worker ist kein Modul und läuft dort in einem eigenen Kontext (`node:vm`)
  mit Stand-ins für alles, was ihm der Browser gibt.
- Browser-Tests mit Playwright liegen in `../../tests/e2e/` und laufen gegen den lokalen Cluster (`task test:e2e` im
  Repository-Root).

## Datenfluss und Bedienung

- Serverdaten laufen über React Query; keine eigenen Fetch-Effects, Promise-Caches oder Revisionszähler. Lade-,
  Fehler- und Leerzustände sind in jeder Ansicht sichtbar; Fehler werden nicht verschluckt. Still bleiben dürfen nur
  die Auswahllisten am Eingabefeld (`use-suggestions.ts`): Sie helfen beim Schreiben, und der Text geht auch ohne sie
  hinaus. Eine Suche, deren Antwort aussteht, zeigt das, statt „keine Treffer“ zu melden. Einzige Ausnahme vom
  Zählen ist `noteChange` in `src/lib/queries/changes.ts`: Es vermerkt im Cache, was zu einer Abfrage eintraf, unter
  der noch nichts liegt (`docs/specification.md` 5.12). Eine zweite solche Stelle kommt nicht dazu. Kein Zählen ist
  `watchMuting` in `src/lib/queries/muting.ts`: Es merkt sich je Liste der Konversationen nur, welche sie zuletzt
  stumm zeigte, um einen Wechsel zu erkennen, wie auch immer der neue Stand ankommt.
- Fehler laufen über den Katalog `ERROR_POLICIES`: Er ordnet jedem Code Ton, Titel und Wiederholbarkeit zu.
  Komponenten unterscheiden Fälle am `code`, nie mit `instanceof ApiError` oder am HTTP-Status. Ein neuer Code im
  Backend braucht einen Eintrag im Katalog, sonst schlägt `typecheck` fehl. Bei API-Fehlern die `requestId` als
  Referenz anzeigen.
- `src/lib/queries/client.ts` regelt Fehler zentral: Queries wiederholen nur, was der Katalog als wiederholbar
  kennzeichnet. Eine Mutation, deren Fehler nur gemeldet werden soll, setzt `meta: { errorToast: "…" }` statt eines
  eigenen `onError`. Ist der Titel eines Codes an einer Stelle zu allgemein (etwa `limit_reached`), nennt
  `meta.errorTexts` oder `overrides` an `ErrorNote` den genaueren Text.
- Nach einer Mutation steht der neue Zustand sofort: Ihre Antwort wird in den Query-Cache geschrieben
  (`setQueryData`, Hilfen in `src/lib/lists.ts` und `src/lib/spaces.ts`), nachgeladen wird nur im Hintergrund. Kein
  `await` auf `invalidateQueries`, bevor die Ansicht weitergeht. Nach einem Fehler lädt die betroffene Liste neu:
  Meist hat jemand anderes den Stand inzwischen geändert.
- Ein Renderfehler legt nur seinen Bereich lahm: Seitenleiste, Verlauf, Eingabefeld, Thread und jede schwebende Ebene
  haben eine eigene `ErrorBoundary` (`Area`); `FormDialog` und `AlertDialogHost` bringen ihre mit.
- Jede Ansicht setzt den Titel des Fensters: `ContentPage` und `CenteredPage` tun das über `usePageTitle`, gebaut
  wird er nur in `src/lib/title.ts` (Ansicht, Space, Anwendung).
- Der Verbindungsstatus ist sichtbar: Ohne Verbindung zeigt die Oberfläche einen Hinweis, das Eingabefeld bleibt
  bedienbar, und Senden wird nach dem Neuverbinden nachgeholt oder als fehlgeschlagen markiert.
- Menüs und Auswahl-Panels nutzen die Popover-Bausteine, modale Ebenen Dialog, AlertDialog oder Sheet. Keine nativen
  `window.alert`, `window.confirm`, `window.prompt`; Rückfragen laufen über `alert(...)` aus `src/lib/alertdialog.ts`.
- Einstellungen der Benutzer:in liegen in PostgreSQL und laufen über die API. `localStorage` (`nacho-*`, nur über
  `src/lib/storage.ts`) hält nur, was am Gerät hängt: Entwürfe (`draft:<conversationId>`), den zuletzt geöffneten
  Space (`last-space`) und die zuletzt geöffnete Konversation (`last-conversation:<spaceId>`), die Kennung zum
  Kurznamen eines Space (`space-id:<slug>`: Damit weiß der Start vor der ersten Antwort, welchen Space die Adresse
  zeigt), Spaltenbreiten (`panels:<Gruppe>`), eigene Tastenkürzel (`hotkeys`), ob die Leiste zu den Benachrichtigungen
  weggeklickt ist (`notification-prompt`), den Cache für das Theme. Der Entwurf
  einer Antwort liegt unter `draft:<conversationId>:<Ausgangsnachricht>`. Diese Schlüssel sind je Account getrennt
  (`nacho-<accountId>-…`). Daneben steht einmal je Gerät `nacho-account`, der zuletzt angemeldete Account, über den
  der Start die übrigen findet. Abmelden löscht alles zum Account und diesen Verweis (`clearAccountStorage`); jeder
  neue Schlüssel gehört in `AccountKey` und in diese Liste. Außerhalb davon merkt sich nur der Service Worker etwas:
  welche Benachrichtigungen das Gerät kennt und welchem Account das gehört (IndexedDB `nacho-notifications`).
  Abmelden löscht auch das, schließt offene Benachrichtigungen und meldet den Browser bei seinem Push-Dienst ab
  (`forgetSession`); nennt die Seite dem Worker einen anderen Account, löscht er es selbst.
- Formulare prüfen Eingaben vor dem Senden und zeigen Feldfehler aus `ApiError.fields` am betreffenden Feld. Fehler
  an Feldern erscheinen in allen Formularen erst nach dem ersten Absenden, danach folgen sie der Eingabe. Solange
  gespeichert wird, sind wiederholtes Absenden und konkurrierende Aktionen gesperrt.
- Prüfungen im Client sind nie strenger als der Server: `src/lib/validation.ts` folgt für Icon und E-Mail-Adresse
  Regel für Regel `apps/server/internal/validate`, Leerraum am Rand entfernt `trimSpace` wie dort. Längen zählen
  wie dort in Zeichen (Codepoints), nicht in den Einheiten von `length`; ein Eingabefeld begrenzt deshalb auf das
  Doppelte. Zeichen, die der Browser noch nicht kennt (`\p{Cn}`), lässt der Client durch.
- Code-Kommentare nur bei komplexer Logik, die sich aus dem Code allein nicht erschließt, und dann kurz (eine Zeile,
  das Warum statt des Was). Ausgenommen sind `ponytail:`-Markierungen.
- Tastaturbedienung, sichtbarer Fokus, `label` für Formularfelder und ARIA-Live-Bereiche für Statusmeldungen sind
  Pflicht. Neue Nachrichten werden Screenreadern angesagt, ohne den Fokus zu verschieben. Farbe allein trägt keine
  Information. Escape schließt immer die oberste Ebene. Ein Dialog gibt den Fokus beim Schließen an das Element
  zurück, von dem er ausging, auch wenn ihn ein Zustand oder ein Menüeintrag geöffnet hat (`src/lib/focus.ts`).

## Design-System

Die Style Reference mit allen Tokens, Rollen und Regeln steht in `DESIGN.md` neben dieser Datei.

- Schrift nur über die dort festgelegten Rollen; keine `text-xs`, `text-sm`, `text-[13px]` und keine freien Werte für
  `leading`, `tracking`, `font`, `rounded` oder `shadow`.
- Abstände nur aus der dort festgelegten Skala.
- Farben nur über semantische Tokens, keine `#hex`-, `rgb()`- oder `hsl()`-Werte. Das Theme steht auf
  `html[data-theme]`; keine eigenen festen Hell-/Dunkel-Farben, kein `next-themes`.
- `npm run lint` prüft das mit `scripts/check-design.mjs`; Ausnahmen nur als `ALLOW` im Skript.

## Verifikation

- Neue Bedienschritte erhalten einen Schritt im Browser-Test. Abläufe zwischen Personen (Senden, Tipp-Anzeige,
  Lesestand, Mentions) prüft der Test mit zwei angemeldeten Browser-Kontexten.
- Jede Spec importiert `test` und `expect` aus `../../tests/e2e/support/fixtures.ts`. Der Wächter dort lässt einen
  Test scheitern, wenn die Seite eine CSP-Verletzung, einen Fehler in der Konsole oder eine unbehandelte Ausnahme
  meldet; erwartete Fehler gibt der Test gezielt frei (`guard.allowStatus`, `guard.allowSignedOut`,
  `guard.allowConsole`). Eine CSP-Verletzung lässt sich nicht freigeben.
- Eine Erwartung, dass etwas fehlt (`toHaveCount(0)`), steht erst hinter einer, die zeigt, dass die Ansicht fertig
  ist: die Zeile, die Meldung, der Zustand, neben dem das Fehlende stünde. Sonst besteht sie auch auf einer Seite,
  die noch lädt.
- Stellt ein Test die Uhr (`page.clock`), springt er mit `fastForward` und wartet auf die Antwort; unter `runFor`
  läuft die Zeitgrenze jedes Aufrufs ab, bevor seine Antwort da ist.
- Der Browser-Test greift nur über `data-testid`, Rollen, ARIA-Attribute und `data-*`-Zustände zu, nie über
  CSS-Klassen. Einzige Ausnahme sind die Seiten von Keycloak, die keine `data-testid` tragen: Auf sie greift nur
  `../../tests/e2e/support/keycloak.ts` zu, über die festen IDs ihrer Formulare.
- Vor dem Commit `npm run format`. `npm run typecheck`, `npm run build`, `npm run test:unit`, `npm run lint` und
  `npm run api:check` müssen grün sein (`task web:check` im Repository-Root). Kein `any`, kein `@ts-ignore`.
