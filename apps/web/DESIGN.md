# Web Client Design System

The style reference for everything under `apps/web/`. The values themselves are in `src/globals.css`; this file explains
what they are for. `npm run lint` checks the mechanically checkable rules with `scripts/check-design.mjs`.

This reflects milestone M0: a card in the center, a button, a status notice. The system grows with the chat views (M2);
new tokens and roles go here and into `globals.css` first, then into the components.

## Colors

Components use only the semantic tokens (`bg-surface`, `text-muted`, `border-border` …). Raw color values appear only
in `globals.css`; Tailwind's palette colors (`bg-gray-100`, `text-white`) are disabled.

| Token                    | Usage                                                              |
| ------------------------ | ------------------------------------------------------------------ |
| `background`             | Page background                                                    |
| `surface`                | Surfaces on the background: cards, input fields, secondary buttons |
| `surface-raised`         | Highlight on a surface: hover, selected row                        |
| `foreground`             | Text and icons                                                     |
| `muted`                  | Secondary text, placeholders, timestamps                           |
| `border`                 | Lines and borders                                                  |
| `accent`, `accent-hover` | The one primary action of a view; never for text on `background`   |
| `accent-foreground`      | Text and icons on `accent`                                         |
| `danger`                 | Errors and irreversible actions                                    |
| `success`                | Confirmation, active connection                                    |
| `warning`                | Notice of a state that needs attention                             |
| `focus`                  | Focus ring                                                         |

- Light and dark sit side by side per token (`light-dark()`). Without `data-theme` on the `html` element, the system
  setting applies; `data-theme="light"` or `"dark"` fixes the scheme. No `dark:` variants and no custom fixed light/dark
  colors in components.
- Color alone carries no information: a status always also has an icon or a text.
- Text on `background` and `surface` reaches a contrast of at least 4.5:1 with `foreground` and `muted`. A new token is
  checked in both schemes before it is used.
- Keycloak serves the login pages. Their theme (`../keycloak/themes/nacho/`) repeats the colors of `background`,
  `surface`, `foreground`, `border`, `accent` and `focus` as fixed values; if one of them changes here, the theme
  follows.

## Typography

A text role sets size, line height, weight and letter spacing together. Only these roles exist; Tailwind's sizes
(`text-sm`, `text-lg`), arbitrary values (`text-[13px]`) and standalone `leading-*`, `tracking-*` are not allowed.

| Class          | Size / line height           | Usage                                 |
| -------------- | ---------------------------- | ------------------------------------- |
| `text-display` | 28 / 36 px, bold             | Heading of a page outside the chat    |
| `text-title`   | 20 / 28 px, semibold         | Title of a view or dialog             |
| `text-body`    | 15 / 24 px                   | Body text, messages; document default |
| `text-label`   | 14 / 20 px, medium           | Buttons, labels, navigation           |
| `text-caption` | 13 / 18 px                   | Secondary details, status, time       |
| `text-code`    | 13 / 20 px, with `font-mono` | Code                                  |

The roles are defined in two places: as tokens in `src/globals.css` and as the list `TEXT_ROLES` in `src/lib/utils.ts`,
so that `cn` does not mistake a role for a text color and drop it in favor of `text-muted`. A unit test keeps both in
sync.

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

Controls are 40 px tall (`h-10`), 48 px in the large variant (`h-12`). Icons in text and buttons are 16 px (`size-4`).
Intermediate values (`p-5`, `gap-7`) and arbitrary values (`p-[18px]`) do not exist.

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

## What `check-design.mjs` checks

Raw color values, Tailwind's font sizes and palette colors, arbitrary values for typography, radius and shadow, and
standalone `leading-*` and `tracking-*`. The script does not check spacing; the table above applies to it. An exception
is an entry in `ALLOW` in the script, with its reason.
