# Web client: AGENTS.md

Rules for `apps/web/`, in addition to `../../AGENTS.md`. Paths are relative to `apps/web/` unless stated otherwise.

`ARCHITECTURE.md` next to this file says how the client is built and which hook, component or function does what: read
the sections your change touches before you write code, and update them with it. `DESIGN.md` holds the design system.
Only a new or changed rule goes into this file, and a person merges that. `ARCHITECTURE.md` names an exception only to a
rule that points to it for that.

## Code

- Keep existing versions and patterns. Use what is there, a component with its variants, a hook, a function, instead of
  rebuilding it; a new library only if neither the existing ones nor the platform cover the need.
- `src/routes/**` compose their content directly, without `XyzPage` or `XyzView` components. Routes, URL segments and
  search params are English.
- `src/components/<area>/` holds one exported component per file, in kebab-case after its name, with state and flows in
  `use-<name>.ts` next to it. Logic without React goes into `src/lib/`, its unit tests into `tests/unit/`; only the
  service worker and what runs before the bundle lie elsewhere (`ARCHITECTURE.md`, "File structure").
- The primitives in `src/components/ui/` know nothing of the domain (roles, status, API types, texts). A missing variant
  is added there, not at the call site; the pull request shows a changed primitive before and after.
- Never edit what is generated: `src/lib/api/schema.ts` and `error-codes.ts`, `src/messages/generated/`, the manifest
  and the icons.
- No `any`, no `@ts-ignore`, no `biome-ignore`: exceptions go into `biome.json` as `overrides`. An effect that reacts to
  one trigger and reads current values uses `useEffectEvent`, not an incomplete list of dependencies. What is read from
  the DOM or the virtualizer is no dependency.
- Comments only for complex logic that the code does not make clear, one line, the why instead of the what. `ponytail:`
  markers are exempt.
- What only one view needs and is large is loaded with `import()`. Lexical, `shiki`, `cmdk`, `zod` and the emoji data
  each have one module through which everything else uses them (`ARCHITECTURE.md`).

## Data

- Server data goes through React Query and `$api`: queries in `src/lib/queries/<area>.ts`, writes with
  `$api.useMutation`. No own `fetch` or fetch effects, no handwritten paths, types or query keys, no counters or caches
  next to it (exceptions in `ARCHITECTURE.md`, "Server data").
- Only `src/lib/realtime/` holds the connection, reads events and writes them into the cache. Unknown events and fields
  are ignored.
- Loading, error and empty states are visible in every view (exceptions there too). Errors are told apart by `code`
  through `ERROR_POLICIES`, never by `instanceof` or HTTP status, and shown with their `requestId`.
- After a mutation the new state is there at once, from its response; nothing waits for `invalidateQueries` before the
  view moves on.
- Link only through the router; read and set search params only through it, never through `window.location`. No code
  assembles `/s/<slug>/…` or a hostname: one hook gives the current Space, the API the permalinks.
- User settings go through the API. The browser's storage holds only what belongs to the device or the tab, through
  `src/lib/storage.ts`; a new key goes into its types, goes at sign-out, and stands in `ARCHITECTURE.md`, "Settings and
  storage". Read that section before you add a setting: a key of a client setting can never be taken back.
- An open tab and the service worker may be of another build than the server and than each other: each understands the
  one before. The desktop app may be of any earlier release (`../../AGENTS.md`, "Rollouts").

## Security

- The browser holds no token. No secret in the public configuration, no `VITE_*` variable for a value that differs per
  environment.
- The Content-Security-Policy is never loosened, eval is forbidden. A new destination is allowed in the server.
- What people write is rendered without HTML and only through the parts named in "Message text" of `ARCHITECTURE.md`,
  which keep a crafted text from stalling the page. The text of a self-deleting message goes into no query, store or
  cache.
- The browser asks for a permission (notifications, microphone, camera, passkey) only on a click.
- What reports errors to the installation carries no message, address, ID or value.

## Interaction

- Keyboard operation, visible focus, a `label` for every form field and ARIA live regions for status messages are
  mandatory. New messages are announced without moving focus. Color alone carries no information. Escape closes the
  topmost layer, and a dialog returns focus to where it came from.
- Nothing depends on hover. On a touch screen, whatever can be tapped is at least 44 px.
- Menus and selection panels use the popover components, modal layers Dialog, AlertDialog or Sheet, which register with
  `src/lib/layers.ts`. No `window.alert`, `confirm` or `prompt`: `alert(...)` from `src/lib/alertdialog.ts` asks.
- Keyboard shortcuts are listed in `src/constants/hotkeys.ts` and bound with `useHotkey`; no `keydown` listener for one
  (exceptions in `ARCHITECTURE.md`, "Keyboard and focus"). A handler of a text field that interprets Enter, Escape or
  arrow keys asks `isComposing` first.
- Forms validate before submitting and show the errors of `ApiError.fields` at the field, only after the first submit
  and from then on as the input changes. While saving, further submits and competing actions are blocked.
- Checks in the client are never stricter than the server's: `src/lib/validation.ts` follows
  `apps/server/internal/validate` rule by rule. Lengths count in code points, so an input field limits to twice that.
  Characters the browser does not know yet (`\p{Cn}`) pass.
- Every view sets the window title, and every area has its own error boundary.
- A person's name, picture and status are shown through the components in `src/components/members/` (`ARCHITECTURE.md`,
  "People").

## Texts

- Components contain no display texts. They are ICU messages in `src/messages/<language>.json` with English as the
  source, and come through `useMessages`.
- A new or changed text goes into `en.json`, `de.json` and, until translators maintain it in Weblate (#319), `fr.json`.
  Any other language comes from translators: if the placeholders of a text change, delete it there.
- French says "tu" and has a space that does not break before `?`, `!`, `;` (U+202F) and `:` and inside « » (U+00A0).
- One message is a whole sentence, never put together from pieces: a condition chooses between two messages, a count is
  a `plural`, a number `{max, number}`, a date text from `src/lib/format.ts`. An apostrophe is `’`.

## Design

- Typography only through the roles in `DESIGN.md`: no `text-xs`, `text-sm`, `text-[13px]`, no arbitrary values for
  `leading`, `tracking`, `font`, `rounded` or `shadow`. Spacing only from its scale.
- Colors only through semantic tokens: no `#hex`, `rgb()` or `hsl()`, no fixed light or dark colors, no `next-themes`.
- `scripts/check-design.mjs` checks this; exceptions only as `ALLOW` in the script.

## Verification

- Run `npm run format` before committing. `task web:check` must be green; CI runs it on every pull request.
- A new step of interaction gets a step in the browser test (`../../tests/e2e/`), one between people with two signed-in
  browser contexts, one on a phone in `phone.spec.ts`.
- Specs import `test` and `expect` from `support/fixtures.ts`, whose guard fails on a CSP violation, a console error or
  an unhandled exception; expected errors are allowed one by one, a CSP violation never.
- Browser tests find elements only through `data-testid`, roles, ARIA attributes and `data-*` states, never through CSS
  classes (exception in `ARCHITECTURE.md`, "Browser tests").
- Expect that something is absent only after what shows that the view is ready; otherwise the test passes on a page that
  is still loading.
- A test that sets the clock (`page.clock`) jumps with `fastForward` and waits for the response: under `runFor`, the
  time limit of every call expires first.
