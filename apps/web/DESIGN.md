# Design-System des Web-Clients

Die Style Reference für alles unter `apps/web/`. Die Werte selbst stehen in `src/globals.css`; diese Datei erklärt,
wofür sie da sind. `npm run lint` prüft die mechanisch prüfbaren Regeln mit `scripts/check-design.mjs`.

Der Stand ist der von Meilenstein M0: eine Karte in der Mitte, ein Button, ein Statushinweis. Mit den Ansichten
des Chats (M2) wächst das System; neue Tokens und Rollen kommen zuerst hierher und in `globals.css`, dann in die
Komponenten.

## Farben

Komponenten verwenden nur die semantischen Tokens (`bg-surface`, `text-muted`, `border-border` …). Rohe Farbwerte
stehen ausschließlich in `globals.css`, Palettenfarben von Tailwind (`bg-gray-100`, `text-white`) sind abgeschaltet.

| Token                    | Verwendung                                                        |
| ------------------------ | ----------------------------------------------------------------- |
| `background`             | Grund der Seite                                                   |
| `surface`                | Flächen auf dem Grund: Karten, Eingabefelder, sekundäre Buttons   |
| `surface-raised`         | Hervorhebung auf einer Fläche: Hover, ausgewählte Zeile           |
| `foreground`             | Text und Icons                                                    |
| `muted`                  | Nebentext, Platzhalter, Zeitangaben                               |
| `border`                 | Linien und Rahmen                                                 |
| `accent`, `accent-hover` | Die eine Hauptaktion einer Ansicht; nie für Text auf `background` |
| `accent-foreground`      | Text und Icons auf `accent`                                       |
| `danger`                 | Fehler und unumkehrbare Aktionen                                  |
| `success`                | Bestätigung, bestehende Verbindung                                |
| `warning`                | Hinweis auf einen Zustand, der Aufmerksamkeit braucht             |
| `focus`                  | Fokusrahmen                                                       |

- Hell und Dunkel stehen je Token nebeneinander (`light-dark()`). Ohne `data-theme` am `html`-Element gilt die
  Einstellung des Systems; `data-theme="light"` oder `"dark"` legt das Schema fest. Keine `dark:`-Varianten und
  keine eigenen festen Hell-/Dunkel-Farben in Komponenten.
- Farbe allein trägt keine Information: Ein Status hat immer auch ein Icon oder einen Text.
- Text auf `background` und `surface` erreicht mit `foreground` und `muted` mindestens den Kontrast 4,5:1. Ein neues
  Token wird in beiden Schemata geprüft, bevor es verwendet wird.
- Die Login-Seiten liefert Keycloak aus. Ihr Theme (`../keycloak/themes/nacho/`) wiederholt die Farben von
  `background`, `surface`, `foreground`, `border`, `accent` und `focus` als feste Werte; ändert sich hier eines
  davon, zieht das Theme nach.

## Schrift

Eine Schriftrolle legt Größe, Zeilenhöhe, Gewicht und Laufweite gemeinsam fest. Es gibt nur diese Rollen; die
Größen von Tailwind (`text-sm`, `text-lg`), freie Werte (`text-[13px]`) und einzelne `leading-*`, `tracking-*`
sind nicht erlaubt.

| Klasse         | Größe / Zeilenhöhe          | Verwendung                                    |
| -------------- | --------------------------- | --------------------------------------------- |
| `text-display` | 28 / 36 px, fett            | Überschrift einer Seite außerhalb des Chats   |
| `text-title`   | 20 / 28 px, halbfett        | Titel einer Ansicht, eines Dialogs            |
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

Bedienelemente sind 40 px hoch (`h-10`), in der großen Variante 48 px (`h-12`). Icons in Text und Buttons sind
16 px (`size-4`). Zwischenwerte (`p-5`, `gap-7`) und freie Werte (`p-[18px]`) gibt es nicht.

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

## Was `check-design.mjs` prüft

Rohe Farbwerte, Schriftgrößen und Palettenfarben von Tailwind, freie Werte für Schrift, Radius und Schatten sowie
einzelne `leading-*` und `tracking-*`. Abstände prüft das Skript nicht; für sie gilt die Tabelle oben. Eine Ausnahme
steht als Eintrag in `ALLOW` im Skript, mit ihrem Grund.
