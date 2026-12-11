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
| `sunken`                 | Surface below the background: the Space rail                       |
| `overlay`                | Dimming of the page behind a dialog                                |
| `foreground`             | Text and icons                                                     |
| `muted`                  | Secondary text, placeholders, timestamps                           |
| `border`                 | Lines and borders between surfaces                                 |
| `control`                | Borders of input fields, including `Textarea` and `Checkbox`       |
| `accent`, `accent-hover` | The one primary action of a view; never for text on `background`   |
| `accent-foreground`      | Text and icons on `accent`                                         |
| `danger`, `danger-hover` | Errors and irreversible actions                                    |
| `danger-foreground`      | Text and icons on `danger`                                         |
| `success`                | Confirmation, active connection                                    |
| `warning`                | Notice of a state that needs attention                             |
| `focus`                  | Focus ring                                                         |

- Light and dark sit side by side per token (`light-dark()`). Without `data-theme` on the `html` element, the system
  setting applies; `data-theme="light"` or `"dark"` fixes the scheme. No `dark:` variants and no custom fixed light/dark
  colors in components.
- Color alone carries no information: a status always also has an icon or a text.
- Text on `background`, `surface`, `surface-raised` and `sunken` reaches a contrast of at least 4.5:1 with `foreground`
  and `muted`, as do `accent-foreground` on `accent` and `danger-foreground` on `danger`. A new token is checked in both
  schemes before it is used.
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

  `tests/unit/contrast.test.mjs` recomputes these and the text contrasts from `globals.css`; whoever changes a token
  enters the new values here.
- Notices and badges for a state sit on a tinted surface: `bg-warning/10` or `bg-danger/10` with a border in the same
  color. The text on it stays `foreground` or `muted`; only the border and the icon carry the status color. Other
  opacity levels do not exist.
- Whether a member is present is shown by `PresenceIcon` with shape and color at once: a filled circle in `success` for
  online, a moon in `warning` for away, an empty circle in `muted` for offline, plus the status as text for screen
  readers and as a tooltip.
- A mention in the text is a badge with a border on `surface-raised`; a mention of oneself (including `@channel` and
  `@here`) sits, like every notice, on `bg-warning/10` with a border in `warning`. Its text says whom it means; the tint
  only makes it quicker to find. The mention counter on a channel carries an `@` before the number.
- A reaction is a button in `rounded-full` with emoji and count. One's own reaction is pressed (border in `control` on
  `surface-raised`) and carries a check mark: the border alone would not say so.
- Code blocks sit on `surface-raised`. Their syntax colors are tokens of their own (`--code-token-keyword`, `-string`,
  `-string-expression`, `-constant`, `-function`; for diffs `-inserted`, `-deleted`, `-changed`; a link in the color of
  `focus`; comments and punctuation in `muted`, everything else in `foreground`) and, like all colors, live only in
  `globals.css`, one value per scheme. Each reaches at least 4.5:1 on `surface-raised` (light 5.5:1 to 6.6:1, dark 6.8:1
  to 8.5:1); `contrast.test.mjs` recomputes them too. In a diff, `+` and `-` at the start of a line say what was added
  and what was removed; the color only repeats it. Highlighting sets only color, neither bold nor italic, and carries no
  information that the text does not have.
- Keycloak serves the login pages and cannot load `globals.css`. Their theme
  (`../keycloak/themes/nacho/login/resources/css/nacho.css`) repeats `background`, `surface`, `surface-raised`,
  `foreground`, `muted`, `border`, `control`, `accent`, `accent-hover`, `accent-foreground`, `danger`, `focus`,
  `tint-amber`, `avatar-1` and `avatar-2` as fixed values, once for light and once for dark, each with a comment naming
  its source, plus `font-sans`, `font-mono`, `radius-control`, `radius-surface` and `shadow-raised`. If one of them
  changes here, the theme follows; `keycloak-theme.test.mjs` fails until it does. `tint-amber` and the two avatar
  colors are not in `globals.css` yet: until they are, the theme carries the values of the design, and the test compares
  each as soon as it is. The pages are dark when the system is: they have no setting of their own. The logo above the
  card is `public/favicon.svg`, copied into the theme.

## Typography

A text role sets size, line height, weight and letter spacing together. Only these roles exist; Tailwind's sizes
(`text-sm`, `text-lg`), arbitrary values (`text-[13px]`) and standalone `leading-*`, `tracking-*` are not allowed.

| Class          | Size / line height           | Usage                                 |
| -------------- | ---------------------------- | ------------------------------------- |
| `text-display` | 28 / 36 px, bold             | Heading of a page outside the chat    |
| `text-title`   | 20 / 28 px, semibold         | Title of a view or dialog             |
| `text-heading` | 16 / 24 px, semibold         | Heading of a section within a view    |
| `text-body`    | 15 / 24 px                   | Body text, messages; document default |
| `text-label`   | 14 / 20 px, medium           | Buttons, labels, navigation           |
| `text-caption` | 13 / 18 px                   | Secondary details, status, time       |
| `text-code`    | 13 / 20 px, with `font-mono` | Code                                  |
| `text-entry`   | 16 / 24 px                   | Text fields on a touch screen         |

The roles are defined in two places: as tokens in `src/globals.css` and as the list `TEXT_ROLES` in `src/lib/utils.ts`,
so that `cn` does not mistake a role for a text color and drop it in favor of `text-muted`. A unit test keeps both in
sync.

The entries of the sidebar are in normal weight: `SIDEBAR_LINK` sets `font-normal` on top of `text-label`. Bold marks
what is unread: a conversation's name and "Threads" are `font-bold` exactly while they report something unread, next to
the color and the counter, so that the weight is never the only sign. A muted conversation reports nothing unread and
stays in normal weight. In Tailwind 4, `font-normal` and `font-bold` replace the role's weight, and `cn` keeps them next
to the role, because `TEXT_ROLES` sit in the font-size group, not in the font-weight group.

On a touch screen (`pointer-coarse:`), text fields, selects and the composer use `text-entry`: Safari on iOS zooms into
any field whose text is smaller than 16 px and does not zoom back out.

Font families are the system's (`font-sans`, `font-mono`). A custom font would go into the repository as a file, not
come from a third-party server: the Content-Security-Policy allows only the app's own origin.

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
| 24 px (`size-6`)          | The participants in a thread's summary (avatar `xs`)               |
| 32 px (`h-8`, `size-8`)   | Compact controls in rows and notices; small icon of a Space        |
| 36 px (`h-9`)             | Items in navigation and menus                                      |
| 40 px (`h-10`, `size-10`) | Controls (icon only: `iconLg`); avatar and icon of a Space         |
| 48 px (`h-12`, `size-12`) | The large variant of a button; large avatar, large icon of a Space |
| 16 px (`size-4`)          | Icons in text, buttons and menus                                   |
| 44 px (`touch`)           | The smallest target for a finger                                   |

On a touch screen (`pointer-coarse:`), whatever can be tapped is at least 44 × 44 px (`--spacing-touch`, the classes
`h-touch`, `min-h-touch`, `min-w-touch`, `size-touch`). Buttons, input fields, menu and list items, the links of the
sidebar and the Space rail, reaction chips and a thread's summary grow to it; a control that stays drawn smaller (switch,
checkbox) gets an invisible area of that size around it with `touch-target`. With a mouse, the sizes above apply
unchanged.
The app shell has fixed dimensions: the Space rail is 64 px wide (`w-16`), the header of sidebar and content at least
64 px tall (`min-h-16`). A Space's sidebar is 256 px wide and can be dragged between 208 and 416 px; the thread column
starts at 400 px and ranges from 320 px to 60% of the area next to the sidebar. The handle between two columns is a line
in `border` with an 8 px wide area to grab; on hover and while dragging, it takes on `control`. The content keeps at
least 40% of the width next to the sidebar, the conversation at least 30% next to a thread. Content sits in a column of
at most `max-w-3xl`, a card or a dialog in `max-w-md`; the shortcuts dialog, with its rows of name, binding and two
buttons, in `max-w-xl`. The quick switcher is a dialog in `max-w-lg` in the upper third of the window.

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
A confirmation prompt (AlertDialog) stays a card in the middle: it asks one question and has two buttons. Nothing scrolls
sideways from 320 px on.

With a mouse, a message's actions (react, reply, menu) appear only on hover or with focus, at the top edge of its row
and halfway above it, so that they cover no text; while invisible, they accept no click. Without a mouse (`pointer-fine`
does not match), they always sit next to the text. On a touch screen in the narrow layout, only the menu button stays
there; react and reply are in the menu, which a long press on the message also opens. Nothing depends on hover.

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
  restyled per component.
- Transitions are short and affect only color (`transition-colors`). Animated components are built with `motion` in
  `src/components/motion/` and respect `useReducedMotion`.
- Dialogs, sheets and menus appear without animation. Toasts bring the motion of `sonner` with them; it is dropped with
  `prefers-reduced-motion`. Their look comes from the tokens (`src/components/ui/sonner.tsx`), not from the library's
  theme.
- Toasts appear at the top center. Pages end at the bottom edge with their buttons, and the chat composer sits there; a
  toast would lie over both and would stay as long as the mouse pointer rests on it.

## What `check-design.mjs` checks

Raw color values, Tailwind's font sizes and palette colors, arbitrary values for typography, radius and shadow, and
standalone `leading-*` and `tracking-*`. The script does not check spacing; the table above applies to it. An exception
is an entry in `ALLOW` in the script, with its reason.
