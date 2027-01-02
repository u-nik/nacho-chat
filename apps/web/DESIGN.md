# Web Client Design System

The style reference for everything under `apps/web/`. The values themselves are in `src/globals.css`; this file explains
what they are for. `npm run lint` checks the mechanically checkable rules with `scripts/check-design.mjs`.

This reflects milestone M4: the app shell of Space rail, sidebar and content, plus forms, lists, dialogs, menus and
toasts for Spaces, members, invitations and the profile, and the chat views with history, composer, channels and direct
messages, the thread column, reactions, mentions, suggestion lists, quick switcher and shortcuts dialog; since M4 files
on the composer and in messages, search, notifications and pictures as avatar and icon; since v0.27 the layout for
smartphones and touch screens. New tokens and roles go here and into `globals.css` first, then into the components.

## Colors

Components use only the semantic tokens (`bg-surface`, `text-muted`, `border-border` …). Raw color values appear only in
`globals.css`; Tailwind's palette colors (`bg-gray-100`, `text-white`) are disabled.

| Token                    | Usage                                                              |
| ------------------------ | ------------------------------------------------------------------ |
| `background`             | Page background                                                    |
| `surface`                | Surfaces on the background: cards, input fields, secondary buttons |
| `surface-raised`         | Highlight on a surface: hover, selected row                        |
| `sunken`                 | Surface below the background; unused since the shell (v0.39)       |
| `overlay`                | Dimming of the page behind a dialog                                |
| `foreground`             | Text and icons                                                     |
| `muted`                  | Secondary text, placeholders, timestamps                           |
| `border`                 | Lines and borders between surfaces                                 |
| `control`                | Borders of input fields, including `Textarea` and `Checkbox`       |
| `accent`, `accent-hover` | The one primary action of a view; never for text on `background`   |
| `accent-foreground`      | Text and icons on `accent`                                         |
| `danger`, `danger-hover` | Errors and irreversible actions                                    |
| `danger-foreground`      | Text and icons on `danger`                                         |
| `success`                | Confirmation, presence, a call that is on                          |
| `warning`                | Notice of a state that needs attention                             |
| `focus`                  | Focus ring                                                         |
| `tint-amber`             | The glow of the shell; a background only, never text or status     |
| `avatar-1` … `avatar-6`  | Tones of initials avatars and Space icons; backgrounds only        |
| `surface-glass`          | `surface` at 60 % over the shell: hover on the shell, switcher     |
| `qr-dark`, `qr-light`    | A QR code's modules and its background; fixed, in every scheme     |

- Two gradients are tokens, and no component writes a gradient or a mixed color of its own (`check-design.mjs`):
  - `gradient-shell`: `radial-gradient(80% 55% at 0% 0%, var(--tint-amber), transparent)` over `nav`, which in Nacho's
    own theme is `background`. It lies behind the rail, the sidebar and the drawer, never behind the conversation or
    the thread.
  - `gradient-primary`: `linear-gradient(135deg, var(--accent), var(--accent-hover))`, only for Send, the mention
    counters, the "New" divider and "n new". Its text is `accent-foreground`, which reads at both ends.
  - The lines of the dividers fade in `globals.css` as well: `line-fade-in` and `line-fade-out` from transparent to
    `border` and back, `line-fade-accent` from transparent to `accent`.
- Light and dark sit side by side per token (`light-dark()`). Without `data-theme` on the `html` element, the system
  setting applies; `data-theme="light"` or `"dark"` fixes the scheme. No `dark:` variants and no custom fixed light/dark
  colors in components.
- Color alone carries no information: a status always also has an icon or a text.
- Text on `background`, `surface`, `surface-raised` and `sunken` reaches a contrast of at least 4.5:1 with `foreground`
  and `muted`, as do `accent-foreground` on `accent` and `danger-foreground` on `danger`. A new token is checked in both
  schemes before it is used. The whole table of pairs and their minimums is `CONTRAST_RULES`, `GLASS_RULES` and
  `TONE_RULES` in `src/lib/theme.ts`:

  | Color                                             | On                                                                                     | Minimum |
  | ------------------------------------------------- | -------------------------------------------------------------------------------------- | ------- |
  | `foreground`, `muted`                             | `background`, `surface`, `surface-raised`, `sunken`                                    | 4.5:1   |
  | `danger`, `success`, `warning`                    | `background`, `surface`, `surface-raised`                                              | 4.5:1   |
  | `danger`, `success`, `warning` (only icons there) | `sunken`                                                                               | 3:1     |
  | `control`                                         | `background`, `surface`, `surface-raised`                                              | 3:1     |
  | `focus`                                           | `background`, `surface`, `surface-raised`, `sunken`                                    | 3:1     |
  | `focus` (a link in code), the syntax colors       | `surface-raised`                                                                       | 4.5:1   |
  | `accent-foreground`                               | `accent`, `accent-hover`                                                               | 4.5:1   |
  | `danger-foreground`                               | `danger`, `danger-hover`                                                               | 4.5:1   |
  | `nav-foreground`, `nav-muted`                     | `nav`, `nav-sunken`, `nav-surface`, `nav-raised`, `tint-amber`                         | 4.5:1   |
  | `nav-danger`, `nav-success`, `nav-warning`        | `nav`, `nav-surface`, `nav-raised` (`nav-sunken`, `tint-amber`: 3:1, only icons there) | 4.5:1   |
  | `nav-control`                                     | `nav`, `nav-surface`, `nav-raised`, `tint-amber`                                       | 3:1     |
  | `nav-focus`                                       | `nav`, `nav-sunken`, `nav-surface`, `nav-raised`, `tint-amber`                         | 3:1     |
  | `nav-foreground`, `nav-muted`                     | `surface-glass` over `tint-amber` and over `nav`                                       | 4.5:1   |
  | `foreground`                                      | both ends of each `avatar-*` (the tone, and its mix with `surface`)                    | 4.5:1   |
  | `nav-foreground`                                  | both ends of each `nav-avatar-*` (mixed with `nav-surface`)                            | 4.5:1   |
  | `nav-selected-foreground`, `nav-selected-muted`   | `nav-selected`                                                                         | 4.5:1   |
  | `nav-selected-danger`, `-success`, `-warning`     | `nav-selected`                                                                         | 4.5:1   |

- The boundary of an input field must be recognizable (WCAG 1.4.11, at least 3:1 against the adjacent surface). That is
  what `control` is for; at about 1.3:1, `border` is deliberately quieter and only separates surfaces. A `Switch` that
  is off shows its track in `muted` and its thumb in `surface`. The computed values (OKLCH → sRGB → luminance):

  | Pair                                            | Light  | Dark   |
  | ----------------------------------------------- | ------ | ------ |
  | `control` on `background`                       | 3.49:1 | 4.00:1 |
  | `control` on `surface`                          | 3.64:1 | 3.67:1 |
  | `control` on `surface-raised` (read-only field) | 3.29:1 | 3.24:1 |
  | `muted` on `background`                         | 6.29:1 | 7.51:1 |
  | `muted` on `surface`                            | 6.56:1 | 6.89:1 |
  | `muted` on `surface-raised`                     | 5.93:1 | 6.08:1 |

  `tests/unit/contrast.test.mjs` recomputes these and every pair of the table above from `globals.css`, with the
  functions of `src/lib/color.ts` that the colors of one's own use too; whoever changes a token enters the new values
  here.
- Notices and badges for a state sit on a tinted surface: `bg-warning/10` or `bg-danger/10` with a border in the same
  color. The text on it stays `foreground` or `muted`; only the border and the icon carry the status color. The bars
  above the content are panels instead, and only their icon carries it (Spacing and sizes).
  `tests/unit/contrast.test.mjs` checks this in Nacho's colors: `foreground` and `muted` at 4.5:1 on `warning/10` and
  `danger/10` over `surface` and `surface-raised`, the border at 3:1 against it. Colors of one's own do not guarantee
  these pairs yet (#115).
- One color shows through another only at named levels: `/10` for the tint of a status, and three tokens in
  `globals.css`: `opacity-flash` (24 %, the accent of a permalink's flash), `opacity-tone` (55 %, the mix inside an
  avatar's tone) and `opacity-glass` (60 %, `surface-glass`). An element is hidden (`opacity-0`), dimmed (`opacity-50`:
  disabled, muted or archived) or shown (`opacity-100`). No component writes a level of its own; only the keyframes of
  the typing indicator pulse its dots between 0.35 and 1.
- Initials avatars and Space icons sit on a tone: a gradient from `avatar-1` … `avatar-6` to the tone mixed with
  `surface`, with the text in `foreground` (`avatar-tone`, `data-tone`). The tone comes from `avatarTone(id)` in
  `src/lib/avatar-tone.ts`, a hash of the ID modulo 6: a member has the same tone in every view of their Space, a Space
  the same icon color everywhere, and the account's own avatar in the rail takes the account's ID. A picture or an emoji
  is shown as it is, on the neutral surface; so are the initials of a Space without an ID yet (a Space being created,
  the Space of an invitation). How many initials an avatar holds follows from its size (`avatarLetters` in
  `src/lib/avatar.ts`): none at 16 px, one at 24 px, two from 32 px on.
- Whether a member is present is shown by `PresenceIcon` with shape and color at once: a filled circle in `success` for
  online, a moon in `warning` for away, an empty circle in `muted` for offline, plus the status as text for screen
  readers and as a tooltip. At the corner of an avatar (`badge`) it is a disc of 14 px in `surface`, 4 px over the
  avatar's edge, with a mark of 10 px: a filled dot in `success`, a filled moon in `warning`, a ring with a 2 px stroke
  in `muted`.
- Somebody whose notifications are paused carries `CirclePause` (16 px, `muted`) next to the status (`PausedIcon`), with
  the text for screen readers and as a tooltip. The status keeps its shape and color. Where the status is a disc on an
  avatar, the mark stands behind the name instead: two discs do not fit there. `BellOff` is something else, a
  conversation one has muted.
- The status a member gave themselves is its emoji at 16 px behind the name (`CustomStatusMark`), an emoji of the Space at
  the size of a reaction, without a badge or a tint of its own. Next to the presence it comes after `CirclePause`. The
  tooltip (`Tooltip`: `surface`, a border in `border`, `rounded-control`, `shadow-raised`, at most 288 px wide) shows the
  emoji and the text in `text-label` and the end below it in `caption` and `muted`. In the suggestions for a mention text
  and end stand behind the emoji in one line, "Text · Until 14:30", in `caption` and `muted`, and give way first; in the
  header of a direct message the text stands in the line below the name. What its form offers are `secondary` buttons at
  `sm` that wrap, each with emoji, text and, in `caption` and `muted`, how long it lasts; one is pressed while the form
  holds just that.
- A name or a picture of a person that stands by itself is a button that opens their profile card. The name looks like
  text and is underlined while a pointer is over it; a picture does not change. The card (`ProfileCard`) is a popover of
  320 px beside the name, in a narrow window a sheet from the bottom: the picture at 48 px next to the name in
  `text-heading` with the presence behind it, below it the name of the account in `caption` and `muted`, the title in
  `text-label` and the badges; then the status of one's own, then the facts as a `dl` (`Fact`), and at the end the
  actions as buttons at `sm` that wrap, "Message" as the one primary one. What is not known takes no space, and two lines
  of `LoadingLines` stand for the facts until they are there.
- A mention in the text is a badge with a border on `surface-raised`; a mention of oneself (including `@channel` and
  `@here`) sits, like every notice, on `bg-warning/10` with a border in `warning`. Its text says whom it means; the tint
  only makes it quicker to find. A channel the person cannot see is the same badge in `muted`, with a lock. A group's
  card names the group in `text-heading`, with "@handle · n members" in `caption` below it, and lists its members with
  one-letter avatars and their presence at the end of the row; oneself is marked "(you)".
- Counters are the `Badge` variants `count` and `mention`: unread messages a pill on `surface` with a border, mentions
  on `gradient-primary` (the utility of the same name) in `accent-foreground` with an `@` before the number, both at
  weight 600 and 20 px tall. In the Space rail they sit at the top right of the icon. In the sidebar the unread count
  comes first, then the mentions ("5 @2", `sidebarCounters` in `src/lib/conversations.ts`, `SidebarCounters`). The number is hidden from screen
  readers; a text next to it says what it counts. The variant `new` is "New" on the divider and "n new" on a thread, on
  `gradient-primary` as well.
- A reaction is a button in `rounded-full` with emoji and count. One's own reaction is pressed (border in `control` on
  `surface-raised`) and carries a check mark: the border alone would not say so.
- The priority of a message (specification 3.7) is the `Badge` variant `warning` with `Flag` for "Important" and `danger`
  with `Siren` for "Urgent" (`PriorityMark`), the same wherever messages are listed: in the history after the name, in
  a row without a header above the text, in a list on the line of the author. The message itself gets no surface and no
  border of its own. That it asks to be acknowledged is `CircleCheck` and a text in `caption` and `muted`
  (`AcknowledgementRequest`), only where there is no button to say so: at the composer and on a scheduled message.
- "Acknowledge" below such a message, before the reactions, is the `Button` primitive in `outline` and `sm` with
  `CircleCheck`; pressed it is on `surface-raised` with a check mark and says "Acknowledged". Once it can no longer be
  taken back it stays as it is, keeps its focus and says so on hover (`aria-disabled`, without fading). The number next
  to it is a button in `ghost` that opens the dialog.
- Buttons in a message (specification 3.7) stand below its text, in the order of the message, as the `Button`
  primitive in `sm` with 8 px between them; nothing new is drawn for them. Their three looks are variants that exist
  (`BUTTON_VARIANTS` in `src/lib/message-buttons.ts`):

  | Look      | Variant     | Colors                              |
  | --------- | ----------- | ----------------------------------- |
  | `plain`   | `secondary` | `foreground` on `surface`, `border` |
  | `primary` | `primary`   | `accent-foreground` on `accent`     |
  | `danger`  | `danger`    | `danger-foreground` on `danger`     |

  A long label wraps instead of leaving the row; on a touch screen each button is at least 44 px. Whoever may not
  choose sees them disabled, with a line in `caption` and `muted` that names who may. The button being chosen shows a
  spinning `LoaderCircle` and the others are disabled until the server answers: nothing shows a choice before it is
  true. Once decided, a line in `caption` stands in their place with `CircleCheck` ("Anna chose Approve"); expired
  buttons with `Clock`, closed ones with `Ban`, both in `muted`. The icon only repeats what the text says, and screen
  readers hear the line when it changes while the message is shown. `contrast.test.mjs` checks the three looks and the
  line in light and dark.
- Code blocks sit on `surface-raised`. Their syntax colors are tokens of their own (`--code-token-keyword`, `-string`,
  `-string-expression`, `-constant`, `-function`; for diffs `-inserted`, `-deleted`, `-changed`; a link in the color of
  `focus`; comments and punctuation in `muted`, everything else in `foreground`) and, like all colors, live only in
  `globals.css`, one value per scheme. Each reaches at least 4.5:1 on `surface-raised` (light 5.5:1 to 6.6:1, dark 6.8:1
  to 8.5:1); `contrast.test.mjs` recomputes them too. In a diff, `+` and `-` at the start of a line say what was added
  and what was removed; the color only repeats it. Highlighting sets only color, neither bold nor italic, and carries no
  information that the text does not have.
- The navigation (the Space rail, the sidebar and, in a narrow window, the drawer) has tokens of its own: `nav` (the
  shell's color under its glow), `nav-sunken`, `nav-surface`, `nav-raised` (hover), and `nav-foreground`, `nav-muted`,
  `nav-border`, `nav-control`, `nav-focus`, `nav-danger`, `nav-success`, `nav-warning` on them, and the tones
  `nav-avatar-1` … `nav-avatar-6`. `tint-amber`, the glow of the shell, belongs to the navigation too. The rail, the
  sidebar and the drawer carry the class `nav-scope`, as does whatever else lies on the shell (the handles between the
  panels, the sidebar's column). It gives these values to the ordinary tokens (`--background`,
  `--sunken`, `--surface`, `--surface-raised`, `--foreground`, `--muted`, `--border`, `--control`, `--focus`, the
  status colors and the avatar tones) and sets the text color: the components inside use the ordinary tokens as
  everywhere else. Popovers and dialogs opened from the navigation are rendered outside it and keep the colors of the
  content.
- The current entry in the sidebar carries `nav-current` (in `aria-[current=page]:`): it floats on the shell with
  `shadow-raised`, its background is `nav-selected`, and whatever it draws (text, the counters, the presence of a
  direct message, a status) takes `nav-selected-foreground`, `nav-selected-muted` and `nav-selected-danger`,
  `-success`, `-warning`, which are read on `nav-selected`; a counter's own surface (`surface`, `surface-raised`) is
  `nav-selected` there too. An avatar keeps the text and surface of the navigation (`--avatar-text`, `--avatar-under`,
  which `nav-scope` sets and `nav-current` leaves alone), so that its initials read on its tone. Selected may be
  lighter or darker than Navigation.
- In Nacho's own theme the navigation tokens take the values of the content (`nav` is `background`, `nav-sunken` is
  `sunken`, `nav-selected` is `surface`, `nav-selected-foreground` is `foreground` and so on), so it matches the
  content. `contrast.test.mjs` checks both utilities.
- The first-run screen of the desktop app (`../desktop/src/start.css`) is a page of the app and cannot load
  `globals.css`. It repeats `background`, `surface`, `surface-raised`, `foreground`, `muted`, `border`,
  `control`, `accent`, `accent-hover`, `accent-foreground`, `danger` and `focus` in light and dark, plus `font-sans`,
  `radius-control`, `radius-surface`, `shadow-raised`, `dur-1`, `ease-out` and the sizes, line heights, weights and
  letter spacing of the text styles, each with a comment naming its source. `desktop-start.test.mjs` holds them to this
  file. The screen follows the system's light or dark. Its logo is `public/favicon.svg`, copied as
  `../desktop/src/nacho.svg`.

## Colors of one's own

A member can give each Space four colors of their own: Navigation, Selected, Accent and Background, each `#rrggbb`. `deriveTheme` in `src/lib/theme.ts` computes every token from them so that every pair
of the contrast table holds for any choice; `tests/unit/theme.test.mjs` checks this for every preset and for many random
sets.

- Background decides whether the content is light or dark: light when dark text reads better on it than light text.
  That sets `color-scheme` and decides which of Nacho's two sets the text, status, syntax and `overlay` colors start
  from.
- `surface` is Background itself. `background`, `surface-raised`, `sunken` and `border` shift its lightness in OKLCH by
  the same steps as Nacho's own tokens (light: −0.015, −0.035, −0.05, −0.11; dark: −0.04, +0.045, −0.07, +0.115). A step
  that would leave the range of lightness or turn a light surface dark goes the other way.
- `foreground`, `muted`, `control`, `focus`, the status and the syntax colors keep the hue of their starting value; their
  lightness moves away from the surfaces until each reaches its minimum on every surface of the table. Black reaches
  4.58:1 on every light surface and white on every dark one, so this always succeeds.
- `accent` is Accent itself. `accent-foreground` is near black or near white, whichever reads better on it; one of the
  two always reaches 4.5:1. `accent-hover` moves the lightness of Accent by 0.05, darker in a light theme and lighter in
  a dark one, or the other way if the text on it would no longer read. `danger-foreground` and `danger-hover` follow
  the same rules on the derived `danger`.
- The navigation tokens follow from Navigation in the same way, with Navigation as `nav` and the steps of Nacho's own
  navigation (light: `nav-sunken` −0.035, `nav-surface` +0.015, `nav-raised` −0.02, `nav-border` −0.095, `tint-amber`
  −0.045; dark: −0.03, +0.04, +0.085, +0.155, +0.085). The glow of the shell is therefore Navigation itself, a little
  darker or lighter, in its hue. Whether the navigation is light or dark follows from Navigation, not from Background.
- The avatar tones start from Nacho's own tones in the scheme of Background (`avatar-*`) and of Navigation
  (`nav-avatar-*`) and keep their hue; here the tone moves, not the text: lighter under dark text, darker under light
  text, until `foreground` (or `nav-foreground`) reads on the tone and on its mix with `surface` (or `nav-surface`). At
  white or black it always does.
- Selected becomes `nav-selected`. If it is closer to Navigation than 1.3:1, it moves away from it until it can be told
  apart; the presets meet this as they are. The colors on it (`nav-selected-*`) start from Nacho's set of its own
  scheme and are derived on the new value. Nacho's own theme lets the current entry float as `surface` with a shadow
  (`nav-current`). Its tile still names `surface-raised` as Selected, so that Selected and Background differ there; like
  `surface` it is closer than 1.3:1 to Navigation, and custom colors start from it moved away (`asShown`).
- Every derived token is a `#rrggbb` value, exactly what the screen shows: the contrasts are computed on it, not on a
  color outside sRGB that the browser would clip. `overlay`, which dims the page behind a dialog, is the one exception:
  `#rrggbbaa`, with its transparency.
- In a Space with colors of one's own, the shell sets the derived tokens on `<html>` through the CSSOM
  (`src/lib/appearance.ts`), `data-theme` to the scheme of Background and `data-nav-theme` to that of Navigation, which
  gives the navigation its own `color-scheme`. Outside a Space and in a Space without colors of one's own, Nacho's own
  tokens apply in the account's scheme (`data-theme` for Light or Dark, none for System). `theme-color` follows
  Navigation; in Nacho's own theme that is `background`.
- The presets (`src/constants/themes.ts`) and a person's own choice are the only colors outside `globals.css`: a tile
  and the dialog show them as they are (`ColorSwatch`, the color fields), because that is what is being chosen. The
  dialog's preview uses the ordinary tokens and classes, with the derived values set on its own element.

## Typography

A text role sets size, line height, weight and letter spacing together. Only these roles exist; Tailwind's sizes
(`text-sm`, `text-lg`), arbitrary values (`text-[13px]`) and standalone `leading-*`, `tracking-*` are not allowed.

| Class           | Size / line height           | Usage                                 |
| --------------- | ---------------------------- | ------------------------------------- |
| `text-display`  | 28 / 36 px, bold             | Heading of a page outside the chat    |
| `text-title`    | 20 / 28 px, semibold         | Title of a view or dialog             |
| `text-headline` | 18 / 26 px, semibold         | Largest heading in a message          |
| `text-heading`  | 16 / 24 px, semibold         | Heading of a section within a view    |
| `text-body`     | 15 / 24 px                   | Body text, messages; document default |
| `text-label`    | 14 / 20 px, medium           | Buttons, labels, navigation           |
| `text-caption`  | 13 / 18 px                   | Secondary details, status, time       |
| `text-code`     | 13 / 20 px, with `font-mono` | Code                                  |
| `text-entry`    | 16 / 24 px                   | Text fields on a touch screen         |
| `text-emoji`    | 32 / 40 px                   | A message of nothing but a few emoji  |

The roles are defined in two places: as tokens in `src/globals.css` and as the list `TEXT_ROLES` in `src/lib/utils.ts`,
so that `cn` does not mistake a role for a text color and drop it in favor of `text-muted`. A unit test keeps both in
sync.

The entries of the sidebar are in normal weight: `SIDEBAR_LINK` sets `font-normal` on top of `text-label`. Semibold
(600) marks what is unread: a conversation's name, "Threads" and "Direct messages" are `font-semibold` in `foreground`
exactly while they report something unread, "Activity" while a mention of the person is unread, and "Saved" while a reminder is due (`SIDEBAR_UNREAD`), next to the counter, so that the weight is never the only sign. A muted
conversation reports nothing unread and stays in normal weight. Counters are at 600 as well. A pencil (`Pencil`, 16 px,
`muted`) marks a conversation in which a draft waits: it is no counter and changes no weight. In Tailwind 4,
`font-normal` and `font-semibold` replace the role's weight, and `cn` keeps them next to the role, because `TEXT_ROLES`
sit in the font-size group, not in the font-weight group.

On a touch screen (`pointer-coarse:`), text fields, selects and the composer use `text-entry`: Safari on iOS zooms into
any field whose text is smaller than 16 px and does not zoom back out.

Font families are the system's (`font-sans`, `font-mono`). A custom font goes into the repository as a file with its
license, not onto a third-party server: the Content-Security-Policy allows only the app's own origin. There is one, for
formulas (`math` in `globals.css`): STIX Two Math, at 1.1 times the size of the text, because its letters are smaller.

## Spacing and sizes

Spacing (`p-*`, `m-*`, `gap-*`) comes from the 4-pixel grid with these steps:

| Step | Value | Typical usage                            |
| ---- | ----- | ---------------------------------------- |
| `1`  | 4 px  | Between an icon and closely related text |
| `2`  | 8 px  | Within a component                       |
| `3`  | 12 px | Between related components               |
| `4`  | 16 px | Between paragraphs and groups            |
| `6`  | 24 px | Page margin, between sections            |
| `8`  | 32 px | Card padding                             |
| `12` | 48 px | Between areas of a page                  |

Intermediate values (`p-5`, `gap-7`) and arbitrary values (`p-[18px]`) do not exist.

| Size                      | Usage                                                              |
| ------------------------- | ------------------------------------------------------------------ |
| 24 px (`size-6`)          | The participants in a thread's summary (avatar `xs`, one letter)   |
| 32 px (`h-8`, `size-8`)   | Compact controls in rows and notices; small icon of a Space        |
| 36 px (`h-9`)             | Items in navigation and menus                                      |
| 40 px (`h-10`, `size-10`) | Controls (icon only: `iconLg`); avatar and icon of a Space         |
| 48 px (`h-12`, `size-12`) | The large variant of a button; large avatar, large icon of a Space |
| 16 px (`size-4`)          | Icons in text, buttons and menus                                   |
| 44 px (`touch`)           | The smallest target for a finger                                   |

On a touch screen (`pointer-coarse:`), whatever can be tapped is at least 44 × 44 px (`--spacing-touch`, the classes
`h-touch`, `min-h-touch`, `min-w-touch`, `size-touch`). Buttons, input fields, menu and list items, the links of the
sidebar and the Space rail, reaction chips and a thread's summary grow to it; a control that stays drawn smaller (switch,
checkbox, a link below the second step of the sign-in) gets an invisible area of that size around it with
`touch-target`; where the areas of two would overlap, one grows only away from the other (`touch-target-up`,
`touch-target-down`). The name above a message has only the room of its own row, 32 px: the picture next to it opens the
same card and takes a finger in full. A mention in a text, the name in front of an action (`/me`) and "(edited)" on
one's own message are as high as their line, like a link there: any more would cover the lines around them. With a
mouse, the sizes above apply unchanged.
The app shell has fixed dimensions: the Space rail is 64 px wide (`w-16`), the header of sidebar and content at least
64 px tall (`min-h-16`). A Space's sidebar is 256 px wide and can be dragged between 208 and 416 px; the thread column
starts at 400 px and ranges from 320 px to 60% of the area next to the sidebar. The handle between two panels is the
8 px gap between them (`ResizableHandle`), which shows a line in `control` on hover and while dragging. The content
keeps at least 40% of the width next to the sidebar, the conversation at least 30% next to a thread. Content sits in a
column of at most `max-w-3xl`, a card in `max-w-md`.

A dialog has one of two widths, named by `size` at `DialogContent` and `FormDialog`: `xl` (576 px, `max-w-xl`) if it
holds a list, several fields or settings, `md` (448 px, `max-w-md`) if it asks for confirmation or has one or two short
fields, such as the name of a channel group. A confirmation prompt (AlertDialog) is at most 448 px wide. The quick
switcher is a dialog in `max-w-lg` in the upper third of the window; its rows also stand in the dialog "Forward
message", in a list of its own height below the search field.

The box of a dialog has the border and the corners and never scrolls (`overflow-hidden`). Between the title and the
buttons only the content does (`DialogBody`), 8 px away from the edges, so that a scrollbar that is always shown touches
neither the border nor the corners. The title, the close button and the buttons (`DialogFooter`) stay in view, and with
them the note of a conflict, which says why "Save" is of no use. What a click on "Save" refuses scrolls into view. In a
window lower than 480 px (`low:`), such as a phone on its side or above its on-screen keyboard, title and buttons scroll
along with the content. The buttons stick to the lower edge of what contains them: a `DialogFooter` stands at the end of
the whole content, not in a part of it. Where the dialog is higher than its content (`tall`, below), the content
stretches (`flex-1`), and they stand at the lower edge of the dialog.

The dialog of a channel has tabs (`Tabs`), and `tall` at `FormDialog` keeps it 640 px high from 640 px on, so that the
tabs stay where they are when somebody changes between them; for the same reason the width of the scrollbar stays free.
Below the title stand the quick buttons, `secondary` in `sm` with icon and text, the star first, and 16 px below them
the tabs, with a tab's number as `caption` behind its name. Tabs that do not fit into one row wrap (`flex-wrap`, and
`pointer-coarse:flex-auto` at each: the least width of a finger would otherwise let their names lie over each other);
neither they nor the page scroll sideways. Both lie in a `DialogTop`, which stays in view while the content scrolls,
except below 640 px and in a low window, where it would leave the content too little room.

The star of a favorite is the first thing in a conversation's header, before the icon and the name: a `ghost` button of
32 px (`Star`, 16 px, `muted`), moved 8 px to the left like the button of the drawer, so that the star itself stands at
the header's edge. For a favorite it is filled and in `foreground`; the shape says it, not a color of its own. In the
narrow layout the header has no star: "Add to favorites" (`Star`) and "Remove from favorites" (`StarOff`) are in the
conversation's menu, in every layout. In a channel's dialog the star is the first quick button, with "Favorite" next to
it whether it is one or not, so that the buttons behind it do not move.

A conversation's links stand in a row of their own between its header and the history, with a border in `border` below
it and no background: ghost buttons (`sm`, at most `max-w-56`, a longer title is cut) with their emoji or, without one,
`Link` in `muted`, side by side without a gap. The row scrolls sideways inside itself; the button "Add link" (`Plus`)
stands behind it and stays in view, and is gone while there is no room for another link; the menu of the conversation
then says why. With a mouse, a link's menu ("…") lies on `surface-raised` over the end of the link while the link is
hovered or the menu has focus or is open, so that nothing moves; without a mouse (`pointer-fine` does not match) it
always stands beside the link. While a link is dragged, a 2 px line in `accent` marks its place, as among the channel
groups.

The files of a conversation are rows in the column on the right, with a line in `border` between them: a thumbnail or an
icon on `surface-raised` of 40 px (`rounded-control`), the name as `label` in one line, below it kind and size, then
author and time as `caption` in `muted`. The whole row opens the file and shows `surface-raised` on hover; "Show message"
is a button of its own at its end. The choice of what the list shows and the field for the name stay at the top while the
list scrolls.

The shell (`shell`, `gradient-shell`) lies behind the Space rail and the sidebar, which have no background of their own,
and in the narrow layout behind the drawer. On the desktop the conversation, the thread (or the pins or files in its place) and
every other view (a Space's views, the account, an invitation, what is loading or failed) are floating panels
(`panel`): `surface`, `rounded-surface`, `shadow-raised` and a border in `border`, 8 px apart and 8 px from the window's
edge; the columns around them leave the shadow visible. In the narrow layout `panel` is a plain `surface` that fills the
width without a gap, and outside the shell (signed out, the name gate) the whole window. On the shell:

- Space icons in the rail are 40 px in `rounded-surface`. The active one has a mark at the left edge (4 × 24 px,
  `rounded-full`, `foreground`), a 2 px border in `foreground` and `shadow-raised`; a hovered one `shadow-raised`.
  "Create a Space" is a dashed outline in `control`.
- At the rail's foot is the account's avatar with one's presence in the open Space on its disc, and nothing else: the
  connection shows only while it is missing, as a bar above the content. While one's notifications are paused, a second
  disc of 16 px sits at the avatar's top right, with `CirclePause` in it.
- The sidebar's header shows the Space icon (32 px; not in the narrow layout, where the rail next to it shows it), the
  name as the button of the Space menu (256 px wide: Members, Groups, Invitations, Integrations, Workflows, Shared
  channels and Settings as far as the role allows, then "Mark all as read" while something is unread and the colors of
  one's own), and below it the role, a dot and one's own status as the button of a menu (256 px wide: the status of
  one's own with its end, "Set a status …" or "Change status …" and "Clear status", then "Show as away" or "Show as
  active"). The button shows the presence and its word, or with a status of one's own its emoji and text in the word's
  place; the role gives way to it. On a touch screen the name and the status grow their area for a finger, not their
  box, so that the status stays right below the name: the name's upward (`touch-target-up`), the status's downward
  (`touch-target-down`), so that the two do not overlap. The list below is positioned and keeps its own taps, also
  scrolled: the status's area ends with the header, short of 44 px, since the designs put the switcher right below it.
  The switcher field is 36 px on `surface-glass` with a border, its shortcut "⌘K" in one piece.
- Entries are 36 px tall (44 px on a touch screen); hovered they show `surface-glass`, the current one floats
  (`nav-current`). The name takes the free width, so that the icons for a bot, a conversation shared with another Space
  (`Link2`), paused notifications, muted, archived and somebody no longer active stand at the right edge, before the
  counters; the emoji of the status somebody gave themselves stands right behind the name instead, as everywhere. A direct
  message shows its counterpart's avatar (24 px, one
  letter) with the presence at its corner, a group two avatars of 16 px, one over the other; a counterpart who is no
  longer active is gray (`grayscale`) and dimmed like the name.
- The list of all direct messages stands in the place of the sidebar's content, on the shell like it. Its header is as
  tall as the sidebar's (`min-h-16`): the way back (`ArrowLeft`), the heading in `heading` and "+" as `ghost` buttons of
  40 px; below it the search field (36 px) and the switch "Unread only". An entry has two lines and 8 px padding: the
  picture at 32 px (a group two of 24 px, the letter only on the front one), the name in `foreground`, 600 with something
  unread, with the marks of the sidebar and the time in `caption` and `muted` at the right edge; below it one line of the
  text in `caption` and `muted`, with the counters. Hovered and current it looks like any entry of the sidebar. In the
  narrow layout it is a page with a bordered list (`rounded-surface`), whose entries have 12 × 16 px padding.
- The favorites stand above the channel groups as a section of their own, only while there is one. Channels and direct
  messages are one list there, each entry with its own icon or picture; nothing marks it as a favorite, the section says
  so.
- Channel groups of one's own and the sections "Favorites", "Channels" and "Direct messages" share one heading
  (`sidebar-heading.tsx`), 32 px tall: `caption` at 600 (`font-semibold`) in `muted`, a chevron that points down while
  the list is open, the name; hovered it shows `surface-glass`. The list follows right below it. Collapsed, the heading
  shows the sum of what the list holds as counters. A group's actions ("+" and "…") show on hover, with keyboard focus
  or while one of their menus is open, and always without a mouse (`pointer-fine` does not match); with a mouse they
  share one place with the counters at the right edge, so that the counters line up with those of the entries (8 px from
  the edge) and the actions take their place when they show. Without a mouse the counters stand before the actions. A
  section's buttons always show, with "…" before them once something in it stays unread. Dragging a channel or a
  direct message over a group or over its own section tints that with `surface-glass`, and a 2 px line in `accent` marks
  where it goes in a group, between two entries or before the text of an empty one. The other section and "Favorites"
  show nothing.
- In a group, channels and direct messages stand in one list, each entry as in its own section: a channel with its icon,
  a direct message with its picture. The menu behind a group's "+" shows them the same way.
- A group whose conversations are all among the favorites keeps its box, and the box says so, like an empty "Channels" or
  "Direct messages".
- The form for a new group is a card (`surface`, a border in `border`, `rounded-surface`, 8 px padding) with a button for
  an emoji, a 32 px field and Cancel and Create. An empty group's hint sits in a box with a dashed border in `control`
  (`rounded-control`).
- A list of the sidebar that does not load shows a note with a border in `danger` on `danger/10`, in `caption` with the
  warning icon in `danger`, and below it "Try again" with `RotateCcw` as an outline button (`outline`, a border in
  `control`), here on `surface`, as is "Create channel" in an empty "Channels". The emoji button of the group form is
  `outline` too.

What concerns the whole app stands in a bar above the content (`Bar`), from the rail to the window's edge: a missing
connection, the question for notifications and a running call while the person reads elsewhere, in this order and each
only while there is something to say. A bar is a `panel` like those below it, 8 px from the window's edge and from what
follows; in the narrow layout it is a strip of the full width with a line in `border` below it. It holds its icon
(16 px), the text and then the buttons, with 8 × 16 px padding; where the text would have too little room beside the
buttons, they stand below it. What a bar is about is said by the icon and its color, `warning` for the connection,
`muted` for notifications, `success` for the call, never by a surface or a border of its own. `accent` stays with the
view below: "Allow" is `secondary` and "Hide" `ghost`. A call has the buttons of its own view here, smaller.

The shell fills the part of the window that is actually visible (`--app-top`, `--app-height`: `100dvh`, and above the
on-screen keyboard the visual viewport) and keeps out of the safe areas of the device (`pt-safe`, `pr-safe`, `pb-safe`,
`pl-safe`; the viewport has `viewport-fit=cover`). With `interactive-widget=resizes-content`, Chrome on Android makes the
layout smaller for the on-screen keyboard; Safari on iOS does not, and there the visual viewport sets the height. Zoom
stays allowed: columns, histories and composers keep pinch-zoom; only the edge between two columns keeps the finger for
itself (on a touch screen a 20 px strip, the library's target for a finger). A sheet that rises from the composer
(suggestions) reaches at most to the top of its column, and its list scrolls.

Below the `md` breakpoint (768 px), the layout is narrow:

- Space rail and sidebar are one drawer from the left (Sheet, `w-80`, at most the width minus 48 px). The views open it
  with the menu button at the start of their header; it closes on choosing a conversation or view, on Escape and on
  the back gesture. The rail's counters are in the drawer: while something waits in one of the Spaces, a dot in
  `accent` sits on the menu button, and its label names what.
- An open thread lies over the conversation as a layer of the full width; the conversation stays in place beneath it.
- The columns cannot be dragged.
- Page margins are 16 px (`px-4`) instead of 24 px.
- Suggestion lists at the composer lie above it across its full width, and the emoji picker opens as a sheet from the
  bottom (`bottom-viewport`, at most 85% of the height, `rounded-t-surface`).

Below the `sm` breakpoint (640 px), a dialog fills the visible area (`fill-viewport`, without radius, border and shadow).
A confirmation prompt (AlertDialog) stays a card in the middle: it asks one question and has two buttons, and between
them at most one checkbox for what can happen along with it, which then has the focus first. Nothing scrolls sideways
from 320 px on.

In the history, a message is a row of the 40 px avatar, a 12 px gap and the text, at most `max-w-3xl` wide; the author
is at 600, and the first row of a group has 12 px more above it. A row that continues its author's messages shows its
time in the avatar's place only while it is hovered, has focus or has its menu open, with any pointer. A hovered row is
`surface-raised`. The day divider puts its date between two fading lines, the "New" divider a `new` badge after an
accent line. The history begins with "This is where the conversation begins." in `text-heading`, in a channel with who
created it and when in `caption`, `muted` below it; an empty conversation shows its icon in a 48 px circle on
`surface-raised` above its title and text. The chat with oneself has a title and a text of its own in both places, the text
in `muted`.

A message of one to three emoji and nothing else shows them in `text-emoji`, an emoji of the Space next to them as a
picture of 40 px (`isFewEmoji` in `src/lib/large-emoji.ts`). Everywhere else in a text, an emoji has the size of the
text, and a picture is 20 px. The rich-text field shows a picture at that size as well, alone too, and a line with one is
as high as a line without. A selected one is tinted like the text around it.

An animated emoji of the Space moves in messages, in the rich-text field, in reactions and on the page "Emoji". In a grid or a list to choose
from, only the entry under the pointer or with the focus moves, and next to a name none does (specification 3.28).

A thread's summary is a 32 px row: `MessageSquare`, the participants as 24 px avatars with one letter each, overlapping
by 4 px with a 2 px ring in `surface`, the number of replies at 600, "n new" and the time of the last reply, which the
narrow layout leaves out so that the row stays one line; hovered it gets `surface` with an inset border. A reply that
was also sent to the conversation shows it in `caption` and `muted`: in the thread above the author's line, like a pin,
with `MessageSquareShare` at 12 px; in the history below the author's line as "Replied to a thread:" and one line of the
message it answers, underlined at 600, which together are the button into the thread. "Show newer replies" below such a
message looks like a thread's summary. Reaction chips are `text-caption` at 600; one's own leads with a check mark.
"(edited)" ends the text's last line in `caption` and `muted`; on one's own messages it is a button into the edit
history, underlined. A code block has 8 × 12 px padding and `text-code` on every line, `<pre>` included; a quote has a
4 px bar in `border`. A heading is `text-headline`, `text-heading` or `text-body` in semibold, as far from what stands
around it as a paragraph; in the composer it looks the same. A table has lines of 1 px in `border` around it and between
its rows, 6 × 12 px padding in its cells and its header on `surface-raised`; in the composer there are lines between its
columns too, which show where an empty cell is; wider than the message, it scrolls within it, and so does a formula. A
formula takes the color of its text; on a line of its own it begins at the left, like the text around it. A link preview
is a row at most 480 px wide with 12 px padding: the text, and on its right the picture as an 80 px square.

What a message forwards stands below its text as a block as wide as it needs: `rounded-surface` on `surface` with a
border and 8 × 12 px padding. Its first line has the author's avatar at 24 px, the name at 600, the marks of a message
and the time in `caption` and `muted`; the text and the files follow as in a message, and a file that was left out as
one line with `Paperclip` and the reason. The last line, in `caption` and `muted`, says where the original stands,
underlined where it is a link. Once the original is deleted, `Trash2` and a sentence stand in place of all that. In a
search match and in the dialog the text is at most 192 px tall, and the files are names.

A self-deleting message is a box as wide as it needs: `rounded-surface` with a border on `surface`, first a stopwatch
and what it is in `caption` and `muted`, once open with the time left in `foreground` behind it. Covered, it says below
that how long it can be read, and "Open" (`outline`, `sm`) stands at its end; open, the text takes the place of both,
with "Copy text" (`outline`, `sm`) below it on a touch screen.
The box takes focus when the button or the text goes. A screen reader hears the time left when the message opens, 20
seconds before the end, and that the time is over, not the running clock.

File cards are 320 px wide with a 40 px slot for the type icon. While a file is scanned, a spinner stands in the slot. A
file that was not scanned is a notice: a card with a border in `warning` on `warning/10`, its icon in `warning` on a
slot in `surface`; a blocked one is the same in `danger`. On such a card the line below the name is `foreground`, as in
the designs. A message on its way says "sending …" with a spinner in its meta line next to the name; one that failed
says "Not sent." in `danger`, then its reason in `muted`, with "Try again" as an outline button with `RotateCcw` (the
variant `outline`: a border in `control`, no surface of its own).

Audio and video play in a `MediaPlayer`, a card as wide as a preview image plus its frame: for a video the picture, as
large as a preview image of it, with a round play button in its middle until it plays; then the play button (40 px,
`secondary`), the name in `label` and the buttons of a file card; the position as a `Slider` across the full width; and
in a last row the time in `caption` with even digits, the speed, the volume and full screen as `ghost` buttons. A
`Slider` is a 4 px line in `control`, in `foreground` up to its thumb; the browser's own would put a nearly black line
next to the accent. On a touch screen the volume has no slider: the device has keys for it. One that nothing has scanned
is tinted like such a file card, with the same icon and words above the position.

A screen shown in a call is a `rounded-surface` with a border, on `sunken` where the picture leaves room: most screens
are as light as the panel, and without the border they would run into it. Alone it stands beside the people, a strip of
160 px; two stand side by side at the same width, 12 px apart, above a row with the people, 80 px high (96 px on a touch
screen), in which a screen that is not large comes first. Below 720 px only one is large. The whole picture is the
button that enlarges it. Its other buttons are `secondary` icons: at the upper right of a large screen, and one above
the other along the right edge of a small one, so that its middle stays free. The name stands at the lower left in
`caption` on `surface`: on `surface-glass`, as on the picture of a person, a light screen would show through in the dark
scheme.

"New messages" and "Jump to latest" are one 40 px pill at the bottom center of the history, on `surface` with a border
and `shadow-raised`: an arrow and the text, and while it counts something new the number as a badge on
`gradient-primary` (the look of `mention`, without the `@`). In front of "Anna is typing …" three dots stand for it,
hidden from screen readers: the text says it. Its line is 24 px tall, whether someone types or not.

With a mouse, a message's actions (react, reply, menu) appear only on hover or with focus, as a floating pill
(`rounded-surface`, `shadow-raised`, 4 px padding) at the top right of its row and halfway above it, so that they cover
no text; while invisible, they accept no click. They are never cut off: where the row begins too close to the upper edge
of the list, or above it, they stay 4 px below that edge (`actions-in-view`), over whatever text stands there. Without a
mouse (`pointer-fine` does not match), they always sit next to the text, in the same pill without its shadow. On a touch
screen in the narrow layout, only the menu button stays there, at the top right of a row at least 44 px tall; react and
reply are in the menu, which a long press on the message also opens and which in the narrow layout is a sheet from the
bottom. Nothing depends on hover. On a touch screen, a tap on a message without replies opens its thread; nothing marks
that, since the menu offers the same.

One's own message in a direct message has at most one mark (specification 3.13), at 16 px in `muted` at the right edge
of its last line: `Check` for sent, `Eye` for seen. It has a tooltip and a text for screen readers and is never
announced. Its place is free from the start, beside the pill of the actions and, on a touch screen in the narrow layout,
between the text and the menu button, so that nothing moves when a mark comes or changes.

Menu entries have 8 px to the sides in every menu; a message's menu is 256 px wide, and "Delete …" ends in an ellipsis,
since it asks first. In the account menu, what holds about one's notifications stands above "Pause notifications" as a
line in `caption` and `muted`, with the way out of it right below; the pauses are a submenu. A submenu opens beside its
entry; in the narrow layout, which has no room there, it unfolds below it in the same menu, indented by 24 px, so that
its entries begin where the text above them does. In a list of choices, the chosen entry's check mark leads, in a slot
of 16 px that the others keep empty, so that the names line up. A choice that can be ticked in a menu
(`DropdownMenuCheckboxItem`) leads with a box drawn like `Checkbox`, centered over that slot, and the menu stays open.

The suggestion list at the composer has a heading in `caption` at 600 and `muted`. Its rows reach from edge to edge,
with 16 px to the sides; with any pointer, the selected one is `surface-raised` with a 4 px bar in `foreground` at its
left edge, over its full height: the color alone would not say so. On a touch screen the rows are 48 px. A member shows
their presence at the corner of the avatar; what was typed is bold (`font-bold`: `bolder` on a label at 550 would be
900). What a command offers as its argument is one line: the value in the monospaced font, what it means in `caption`
and `muted` behind it. A group and `@channel` sit in a 32 px circle on `surface-raised`, and a group has a second line in `caption`. In
the narrow layout the list is a sheet with the radius of a surface at its top and `shadow-raised`.

The composer is one floating box: a border in `control`, `rounded-surface`, `shadow-raised`, with the paper clip, in a
channel with workflows to start the lightning (`iconLg`, `ghost`), the field, the emoji and Send. Send is a `muted` icon
without a surface while the message cannot be sent, and on `gradient-primary` once it can; held, it offers "Send later".
At rest the box is one line high, whatever the field holds: of a longer text the first line shows (`first-line`). It
grows only while someone writes (`useComposerActive`), without a transition. In a wide window the toolbar then appears
above the line. In the narrow layout only the paper clip, the field and Send are there at rest; while someone writes, the
field takes the full width with the buttons in a row below it, Send at its end, and its text starts where their icons do
(`px-3`). Only the flag for the priority and the stopwatch of a self-deleting message stand at the end of the text: with
the lightning, that row is full at 360 px. The toolbar would take two rows there: the button "Formatting" shows it. The
placeholder names the conversation, a channel with its "#"; in the narrow layout it is only "Write a message". In a
thread the box begins with a row for the next reply: a checkbox and "Also send to", the channel's name at 600; at rest
it is there only while the checkbox is ticked or has focus. Two buttons (`iconLg`, `ghost`) next to the paper clip
record a clip, and except in a thread a flag before the field opens the menu for the priority. What is chosen there
stands in a row at the top of the box, above the toolbar, with an `X` at its end, also at rest: nothing goes out marked
unseen. What is recorded lies above the box, below the files, in a panel with a border: a dot in `danger`, the time and
what is left of it, "Discard" (`ghost`) and "Stop recording" (`primary`), for a video the camera's picture above them;
then the player without a frame of its own, with "Attach" (`primary`), "Record again" (`outline`) and "Discard"
(`ghost`). A screen reader hears what changes there, not the running clock. Until the clip is decided on, a line in
`caption` and `muted` below the box says why nothing can be sent. Where the Space allows it, a stopwatch (`iconLg`,
`ghost`) right of the field, in every width, opens the times of a self-deleting message, the suggested one marked in
`caption` and `muted`; while one is chosen, the button has a border in `control` on `surface-raised`. The box then
begins with what becomes of the message, at 600, and in `caption` and `muted` what that does not promise, with a cross
to take it back; what cannot go with it is dimmed, and its label says why, also the request for acknowledgement in the
menu of the flag; the chosen priority stands below that. Where the person may not post, a notice in `surface-raised`
with a megaphone stands in the box's place, as for an archived channel; a megaphone as a `muted` badge after the name in
the header marks such a channel. Editing a message is the same box with its files inside; below it, the hint on the
left, "Cancel" (`outline`) and "Save" (`primary`) on the right.

While they load, the history, the sidebar and the lists in the main and the right-hand column (members, channels,
threads, activity, drafts, scheduled and saved messages, search, pins, files) show lines in the shape of what comes (`LoadingLines`, `skeleton`), hidden
from screen readers; for them a text says what is loading (`role="status"`). The lists in dialogs and the other pages
of the administration keep the text alone.

## Radii and shadows

| Class             | Usage                                                            |
| ----------------- | ---------------------------------------------------------------- |
| `rounded-control` | Buttons, input fields, menu items                                |
| `rounded-surface` | Cards, dialogs, popovers                                         |
| `rounded-full`    | Avatars, counters                                                |
| `shadow-raised`   | Surfaces floating above the background: cards, dialogs, popovers |

Tailwind's other radii and shadows are disabled.

## Focus and motion

- Every interactive element shows the focus ring from `globals.css` during keyboard use; it is not removed and not
  restyled per component. There are two exceptions. The composer's box takes the ring of its field (`focus-box`), so
  that the ring goes around the whole box. The row a permalink leads to, which takes focus with reduced motion, shows
  the ring also when a click led there, and inside the row, which fills the history's width (`data-permalink-focus`).
- Motion is short and soft. Only `transform` and `opacity` move, never a height: the virtualized history would measure
  again. Movement carries no information of its own; what it shows is also there without it.
- The tokens: the durations `dur-1` (120 ms), `dur-2` (180 ms) and `dur-3` (240 ms), the curves `ease-out`
  (`cubic-bezier(0.2, 0.8, 0.2, 1)`) and `ease-spring` (`cubic-bezier(0.34, 1.4, 0.64, 1)`), and the animations of
  `globals.css` (`animate-rise`, `-pop`, `-open`, `-column`, `-layer`, `-drawer`, `-sheet`, `-dim`, `-flash`; of
  Tailwind's own only `animate-spin` stays, for what is loading). No other duration, delay or curve is written (`check-design.mjs`); a transition without its own
  takes `dur-1` and `ease-out`.

| What                                      | How                                                                               | Time                   |
| ----------------------------------------- | --------------------------------------------------------------------------------- | ---------------------- |
| A message that arrives live               | rises 8 px and fades in (`animate-rise`), never when loading or scrolling         | `dur-3`, `ease-out`    |
| A counter                                 | grows from 0.6 and fades in when what it shows changes (`usePop`), not at first   | `dur-3`, `ease-spring` |
| A message's toolbar                       | fades in and grows from 0.97 out of its bottom right corner, and back             | `dur-2`, `ease-out`    |
| Menus and popovers                        | open like the toolbar, from their trigger (`animate-open`); close at once         | `dur-2`, `ease-out`    |
| Dialogs                                   | open the same way from their center; close at once                                | `dur-2`, `ease-out`    |
| Pressing a button or reaction             | gives way to 0.96                                                                 | `dur-1`, `ease-out`    |
| A Space icon when hovered or when pressed | rises 2 px, gives way to 0.96, and springs                                        | `dur-2`, `ease-spring` |
| Thread, pins or files column              | comes in 16 px from the right (`animate-column`)                                  | `dur-3`, `ease-out`    |
| Drawer, sheet from the bottom             | slides in from the left or rises, while the dimming fades in                      | `dur-3`, `ease-out`    |
| Thread, pins or files as a layer (narrow) | rises 24 px (`animate-layer`)                                                     | `dur-3`, `ease-out`    |
| A channel group or section collapsing     | its entries fade out and move up 4 px, then the list closes up; the chevron turns | `dur-2`, `ease-out`    |
| Typing indicator                          | three dots light up from 0.35 and rise 3 px, 0.15 s apart (`typing-dots`)         | a loop of 1.2 s        |
| Skeleton lines                            | a band in `surface` runs over them (`skeleton`); the line keeps its color         | a loop of 1.4 s        |
| Permalink                                 | `accent` at 24 % over `surface` and a 2 px inner ring hold for a quarter, then go | 2 s                    |

- Whether a message arrived live, the history knows from the realtime event (`src/lib/live-messages.ts`), not from the
  DOM; one's own message does not rise, it shows at once as it is sent. A row that renders again later stays put.
- A counter pops (grows into place) on a change of what it shows: past "99+" it no longer does. The counters of the open
  conversation, of its Space in the rail and of the threads while a thread is open do not pop: whoever reads at the end
  would see them pop and vanish with every message, until the read state comes back.
- `prefers-reduced-motion: reduce`: no animations, and transitions only for `color`, `background-color` and
  `border-color` (an unlayered rule at the end of `globals.css`). Scaling and rising are written `motion-safe:`, so that
  nothing grows or shrinks. Instead of the flash, the permalink's row is normal at once and takes focus, once, when
  the history or the thread opens there (`focusPermalink` in `src/lib/focus.ts`); once focus leaves it, it is an
  ordinary row again.
- Animated emoji of a Space are pictures and not covered by that rule: `CustomEmojiImage` shows their first frame with
  `prefers-reduced-motion`, and for whoever switched "Play animated emoji" off.
- CSS keyframes and transitions are enough as long as nothing has to move when it leaves the page or be measured while
  it moves. Only then `motion` comes in, through `src/components/motion/` and with `useReducedMotion`.
- Menus, dialogs and sheets close without animation. Toasts bring the motion of `sonner` with them; it is dropped with
  `prefers-reduced-motion`. Their look comes from the tokens (`src/components/ui/sonner.tsx`), not from the library's
  theme.
- Toasts appear at the top center. Pages end at the bottom edge with their buttons, and the chat composer sits there; a
  toast would lie over both and would stay as long as the mouse pointer rests on it. The buttons stand beside the text;
  where there are two of them and the text is a whole sentence, as for a reminder, they stand below it.

## What `check-design.mjs` checks

Raw color values, gradients and mixed colors outside `globals.css`, a color shown through another at a level other
than `/10`, an element's opacity other than 0, 50 and 100, durations, delays and curves of motion other than the
tokens (also `ease-linear`) and `transition-all`, Tailwind's font sizes and palette colors, arbitrary values for
typography, radius and shadow, and standalone `leading-*` and `tracking-*`. `tests/unit/check-design.test.mjs` runs it on samples. The script
does not check spacing; the table above applies to it. An exception is an entry in `ALLOW` in the script, with its
reason.
