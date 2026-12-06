# Design-System des Web-Clients

Die Style Reference für alles unter `apps/web/`. Die Werte selbst stehen in `src/globals.css`; diese Datei erklärt,
wofür sie da sind. `npm run lint` prüft die mechanisch prüfbaren Regeln mit `scripts/check-design.mjs`.

Der Stand ist der von Meilenstein M4: das Grundgerüst aus Space-Leiste, Seitenleiste und Inhalt, dazu Formulare,
Listen, Dialoge, Menüs und Toasts für Spaces, Mitglieder, Einladungen und das Profil sowie die Ansichten des Chats mit
Verlauf, Eingabefeld, Channels und Direktnachrichten, der Thread-Spalte, Reactions, Erwähnungen, Auswahllisten,
Schnellwechsler und Kürzel-Dialog; seit M4 Dateien am Eingabefeld und in Nachrichten, die Suche, Benachrichtigungen
und Bilder als Avatar und Icon. Neue Tokens und Rollen kommen zuerst hierher und in `globals.css`, dann in die
Komponenten.

## Farben

Komponenten verwenden nur die semantischen Tokens (`bg-surface`, `text-muted`, `border-border` …). Rohe Farbwerte
stehen ausschließlich in `globals.css`, Palettenfarben von Tailwind (`bg-gray-100`, `text-white`) sind abgeschaltet.

| Token                    | Verwendung                                                        |
| ------------------------ | ----------------------------------------------------------------- |
| `background`             | Grund der Seite                                                   |
| `surface`                | Flächen auf dem Grund: Karten, Eingabefelder, sekundäre Buttons   |
| `surface-raised`         | Hervorhebung auf einer Fläche: Hover, ausgewählte Zeile           |
| `sunken`                 | Fläche unter dem Grund: die Space-Leiste                          |
| `overlay`                | Abdunklung der Seite hinter einem Dialog                          |
| `foreground`             | Text und Icons                                                    |
| `muted`                  | Nebentext, Platzhalter, Zeitangaben                               |
| `border`                 | Linien und Rahmen zwischen Flächen                                |
| `control`                | Rahmen der Eingabefelder, auch von `Textarea` und `Checkbox`      |
| `accent`, `accent-hover` | Die eine Hauptaktion einer Ansicht; nie für Text auf `background` |
| `accent-foreground`      | Text und Icons auf `accent`                                       |
| `danger`, `danger-hover` | Fehler und unumkehrbare Aktionen                                  |
| `danger-foreground`      | Text und Icons auf `danger`                                       |
| `success`                | Bestätigung, bestehende Verbindung                                |
| `warning`                | Hinweis auf einen Zustand, der Aufmerksamkeit braucht             |
| `focus`                  | Fokusrahmen                                                       |

- Hell und Dunkel stehen je Token nebeneinander (`light-dark()`). Ohne `data-theme` am `html`-Element gilt die
  Einstellung des Systems; `data-theme="light"` oder `"dark"` legt das Schema fest. Keine `dark:`-Varianten und
  keine eigenen festen Hell-/Dunkel-Farben in Komponenten.
- Farbe allein trägt keine Information: Ein Status hat immer auch ein Icon oder einen Text.
- Text auf `background`, `surface`, `surface-raised` und `sunken` erreicht mit `foreground` und `muted` mindestens
  den Kontrast 4,5:1, ebenso `accent-foreground` auf `accent` und `danger-foreground` auf `danger`. Ein neues Token
  wird in beiden Schemata geprüft, bevor es verwendet wird.
- Die Grenze eines Eingabefelds muss erkennbar sein (WCAG 1.4.11, mindestens 3:1 gegen die Fläche daneben). Dafür
  gibt es `control`; `border` ist mit etwa 1,3:1 bewusst leiser und trennt nur Flächen. Ein ausgeschalteter `Switch`
  zeigt seine Spur in `muted`, den Knopf in `surface`. Die gerechneten Werte (OKLCH → sRGB → Leuchtdichte):

  | Paar                                                | Hell   | Dunkel |
  | --------------------------------------------------- | ------ | ------ |
  | `control` auf `background`                          | 3,49:1 | 4,00:1 |
  | `control` auf `surface`                             | 3,64:1 | 3,67:1 |
  | `control` auf `surface-raised` (Feld nur zum Lesen) | 3,29:1 | 3,24:1 |
  | `muted` auf `background`                            | 6,29:1 | 7,51:1 |
  | `muted` auf `surface`                               | 6,56:1 | 6,89:1 |
  | `muted` auf `surface-raised`                        | 5,93:1 | 6,08:1 |

  `tests/unit/contrast.test.mjs` rechnet diese und die Textkontraste aus `globals.css` nach; wer ein Token ändert,
  trägt die neuen Werte hier ein.
- Hinweise und Marken zu einem Zustand liegen auf einer getönten Fläche: `bg-warning/10` oder `bg-danger/10` mit
  Rahmen in derselben Farbe. Der Text darauf bleibt `foreground` oder `muted`; die Statusfarbe tragen nur Rahmen und
  Icon. Andere Deckkraftstufen gibt es nicht.
- Ob ein Mitglied da ist, zeigt `PresenceIcon` mit Form und Farbe zugleich: ein gefüllter Kreis in `success` für
  online, ein Mond in `warning` für abwesend, ein leerer Kreis in `muted` für offline, dazu der Status als Text für
  Screenreader und als Tooltip.
- Eine Erwähnung im Text ist eine Marke mit Rahmen auf `surface-raised`; die eigene (auch `@channel` und `@here`)
  liegt wie jeder Hinweis auf `bg-warning/10` mit Rahmen in `warning`. Wen sie meint, sagt ihr Text; die Tönung
  lässt sie nur schneller finden. Der Zähler für Erwähnungen an einem Channel trägt ein `@` vor der Zahl.
- Eine Reaction ist eine Schaltfläche in `rounded-full` mit Emoji und Zahl. Die eigene ist gedrückt (Rahmen in
  `control` auf `surface-raised`) und trägt einen Haken: Der Rahmen allein sagte es nicht.
- Codeblöcke liegen auf `surface-raised`. Ihre Syntaxfarben sind eigene Tokens (`--code-token-keyword`, `-string`,
  `-string-expression`, `-constant`, `-function`; für Diffs `-inserted`, `-deleted`, `-changed`; ein Link in der
  Farbe von `focus`; Kommentare und Satzzeichen in `muted`, alles Übrige in `foreground`) und stehen wie alle Farben
  nur in `globals.css`, je Schema ein Wert. Jede erreicht auf `surface-raised` mindestens 4,5:1 (hell 5,5:1 bis
  6,6:1, dunkel 6,8:1 bis 8,5:1); `contrast.test.mjs` rechnet auch sie nach. In einem Diff sagen `+` und `-` am
  Zeilenanfang, was dazukam und was wegfiel; die Farbe wiederholt es nur. Die Hervorhebung setzt nur Farbe, weder Fett noch Kursiv, und trägt keine Information, die der Text nicht
  hat.
- Die Login-Seiten liefert Keycloak aus. Ihr Theme (`../keycloak/themes/nacho/`) wiederholt die Farben von
  `background`, `surface`, `foreground`, `border`, `accent` und `focus` als feste Werte; ändert sich hier eines
  davon, zieht das Theme nach. Die Eingabefelder dort behalten den Rahmen von PatternFly; `control` gilt nur im
  Web-Client.

## Schrift

Eine Schriftrolle legt Größe, Zeilenhöhe, Gewicht und Laufweite gemeinsam fest. Es gibt nur diese Rollen; die
Größen von Tailwind (`text-sm`, `text-lg`), freie Werte (`text-[13px]`) und einzelne `leading-*`, `tracking-*`
sind nicht erlaubt.

| Klasse         | Größe / Zeilenhöhe          | Verwendung                                    |
| -------------- | --------------------------- | --------------------------------------------- |
| `text-display` | 28 / 36 px, fett            | Überschrift einer Seite außerhalb des Chats   |
| `text-title`   | 20 / 28 px, halbfett        | Titel einer Ansicht, eines Dialogs            |
| `text-heading` | 16 / 24 px, halbfett        | Überschrift eines Abschnitts in einer Ansicht |
| `text-body`    | 15 / 24 px                  | Fließtext, Nachrichten; Vorgabe des Dokuments |
| `text-label`   | 14 / 20 px, mittel          | Buttons, Beschriftungen, Navigation           |
| `text-caption` | 13 / 18 px                  | Nebenangaben, Status, Zeit                    |
| `text-code`    | 13 / 20 px, mit `font-mono` | Code                                          |

Die Rollen stehen an zwei Stellen: als Tokens in `src/globals.css` und als Liste `TEXT_ROLES` in `src/lib/utils.ts`,
damit `cn` eine Rolle nicht für eine Textfarbe hält und zugunsten von `text-muted` streicht. Ein Unit-Test hält beide
gleich.

Schriftfamilien sind die des Systems (`font-sans`, `font-mono`). Eine eigene Schrift käme als Datei ins
Repository, nicht von einem fremden Server: Die Content-Security-Policy erlaubt nur die eigene Origin.

## Abstände und Größen

Abstände (`p-*`, `m-*`, `gap-*`) kommen aus dem 4-Pixel-Raster mit diesen Stufen:

| Stufe | Wert  | Typische Verwendung                    |
| ----- | ----- | -------------------------------------- |
| `1`   | 4 px  | Zwischen Icon und eng zugehörigem Text |
| `2`   | 8 px  | Innerhalb eines Bausteins              |
| `3`   | 12 px | Zwischen verwandten Bausteinen         |
| `4`   | 16 px | Zwischen Absätzen und Gruppen          |
| `6`   | 24 px | Rand einer Seite, zwischen Abschnitten |
| `8`   | 32 px | Innenabstand einer Karte               |
| `12`  | 48 px | Zwischen Bereichen einer Seite         |

Zwischenwerte (`p-5`, `gap-7`) und freie Werte (`p-[18px]`) gibt es nicht.

| Größe                     | Verwendung                                                                |
| ------------------------- | ------------------------------------------------------------------------- |
| 24 px (`size-6`)          | Die Beteiligten an der Zusammenfassung eines Threads (Avatar `xs`)        |
| 32 px (`h-8`, `size-8`)   | Kompakte Bedienelemente in Zeilen und Hinweisen; kleines Icon eines Space |
| 36 px (`h-9`)             | Einträge der Navigation und von Menüs                                     |
| 40 px (`h-10`, `size-10`) | Bedienelemente (nur mit Icon: `iconLg`); Avatar und Icon eines Space      |
| 48 px (`h-12`, `size-12`) | Die große Variante eines Buttons; großer Avatar, großes Icon eines Space  |
| 16 px (`size-4`)          | Icons in Text, Buttons und Menüs                                          |

Das Grundgerüst hat feste Maße: Die Space-Leiste ist 64 px breit (`w-16`), die Kopfzeile von Seitenleiste und
Inhalt mindestens 64 px hoch (`min-h-16`). Die Seitenleiste eines Space ist 256 px breit und lässt sich zwischen 208
und 416 px ziehen; die Thread-Spalte beginnt mit 400 px und reicht von 320 px bis 60 % der Fläche neben der
Seitenleiste. Der Griff zwischen zwei Spalten ist eine Linie in `border` mit einer 8 px breiten Fläche zum Greifen;
beim Überfahren und Ziehen nimmt sie `control` an. Der Inhalt behält neben der Seitenleiste mindestens 40 % der
Breite, die Konversation neben einem Thread mindestens 30 %. Inhalt steht in einer Spalte von höchstens
`max-w-3xl`, eine Karte oder ein Dialog in `max-w-md`; der Kürzel-Dialog mit seinen Zeilen aus Name, Belegung und
zwei Schaltflächen in `max-w-xl`. Unter dem Breakpoint `md` steht die Seitenleiste
über dem Inhalt statt daneben, ihre Navigation liegt dann in einer Zeile, und ein offener Thread ersetzt die
Konversation. Der Schnellwechsler ist ein Dialog in `max-w-lg` im oberen Drittel des Fensters.

Die Aktionen einer Nachricht (reagieren, antworten, Menü) stehen mit der Maus erst beim Überfahren oder mit dem
Fokus da, am oberen Rand ihrer Zeile und halb über ihm, damit sie keinen Text verdecken; unsichtbar nehmen sie keinen
Klick an. Ohne Maus (`pointer-fine` trifft nicht zu) stehen sie immer neben dem Text.

## Radien und Schatten

| Klasse            | Verwendung                                                     |
| ----------------- | -------------------------------------------------------------- |
| `rounded-control` | Buttons, Eingabefelder, Menüeinträge                           |
| `rounded-surface` | Karten, Dialoge, Popover                                       |
| `rounded-full`    | Avatare, Zähler                                                |
| `shadow-raised`   | Flächen, die über dem Grund schweben: Karten, Dialoge, Popover |

Andere Radien und Schatten von Tailwind sind abgeschaltet.

## Fokus und Bewegung

- Jedes bedienbare Element zeigt bei Tastaturbedienung den Fokusrahmen aus `globals.css`; er wird nicht entfernt
  und nicht je Komponente neu gestaltet.
- Übergänge sind kurz und betreffen nur Farbe (`transition-colors`). Bewegte Bausteine kommen mit `motion` in
  `src/components/motion/` und beachten `useReducedMotion`.
- Dialoge und Menüs erscheinen ohne Animation. Toasts bringen die Bewegung von `sonner` mit; sie entfällt mit
  `prefers-reduced-motion`. Ihr Aussehen kommt aus den Tokens (`src/components/ui/sonner.tsx`), nicht aus dem Theme
  der Bibliothek.
- Toasts stehen oben in der Mitte. Am unteren Rand enden Seiten mit ihren Schaltflächen, und dort steht das
  Eingabefeld des Chats; ein Toast läge über beidem und bliebe liegen, solange der Mauszeiger auf ihm ruht.

## Was `check-design.mjs` prüft

Rohe Farbwerte, Schriftgrößen und Palettenfarben von Tailwind, freie Werte für Schrift, Radius und Schatten sowie
einzelne `leading-*` und `tracking-*`. Abstände prüft das Skript nicht; für sie gilt die Tabelle oben. Eine Ausnahme
steht als Eintrag in `ALLOW` im Skript, mit ihrem Grund.
