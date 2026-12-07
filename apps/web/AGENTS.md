# Web Client: AGENTS.md

This guide applies to all changes under `apps/web/`. The rules in `../../AGENTS.md` apply in addition. Paths in this
document are relative to `apps/web/` unless stated otherwise. Keep existing versions and patterns; introduce new
libraries only if the existing ones and the platform do not cover the need.

The reasoning behind this stack is in `../../docs/specification.md`, section 5.12.

Status: milestone M0 is done: sign-in, home page, API client, realtime connection and design system are in place. This
document describes the target. Whatever it names but M0 does not need yet is missing from the code and arrives with the
milestone that needs it (`../../docs/specification.md`, section 9): everything about messages, the composer, keyboard
shortcuts, files and Web Push, plus `sonner` with `meta.errorToast`, `errorMessage`, `src/lib/alertdialog.ts`,
`src/components/motion/` and the popover and dialog components. Whoever needs one of these first introduces it and does
not rely on it already working.

## Components

The primitives in `src/components/ui/` come from shadcn (`npx shadcn@latest add <name>`) and then belong to the
repository, together with the theme in `src/globals.css` and `cn` in `src/lib/utils.ts`.

- Use existing components and their variants instead of rebuilding similar controls. If a variant is missing, add it to
  the component; do not recreate it at the call site.
- A change to a primitive takes effect everywhere; the PR shows it with before and after screenshots.
- Domain concerns (roles, status, API types, texts) do not belong in `src/components/ui/` but in a wrapper outside it
  that uses the primitive.
- There is no registry of our own as long as Nacho has only this one frontend. With the second one, primitives, theme
  and `cn` move into a registry; from then on they change in the registry first, then here.

## Stack and libraries

- React 19 and TypeScript in strict mode, built with Vite into static files. There is no Node server: the Go `api` role
  serves `index.html`, handles sign-in, holds the session and answers all calls.
- Routes live as files in `src/routes/` (TanStack Router). Search params are typed and are read and set only through the
  router, never through `window.location`.
- Link only through the router (`Link`, `navigate` with typed routes). No code assembles `/s/<slug>/…` or a hostname
  by hand, and exactly one hook provides the current Space: Spaces are meant to be able to run later under subdomains or
  custom domains (`../../docs/specification.md`, section 5.13). The API provides permalinks for copying.
- Sign-in: the browser holds no token. `api` sets a session cookie; a 401 leads to `/auth/login` once. Write calls carry
  the CSRF header that the API client sets. No `keycloak-js`, no token in `localStorage` or in memory. The signed-in
  person comes from `useSignedInAccount`.
- `@tanstack/react-query` manages server data. The query client and provider live in `src/lib/queries/client.ts` and
  `src/components/layout/providers.tsx`.
- On startup, a single call loads what the UI needs first (account, Spaces with counters, conversations of the active
  Space) and fills the cache with it under the same query keys the components use. Routes preload their data in the
  `loader` with `ensureQueryData`.
- Realtime: `src/lib/realtime/` holds the tab's single WebSocket connection. Only there are events read and written into
  the React Query cache (`setQueryData`, otherwise invalidate). Components open no connection, read no frames and know
  no event names. Unknown event types and extra fields are ignored so that old tabs survive new servers.
- After every reconnect and on a gap in the sequence numbers, the conversation list and the visible history are
  reloaded. This replaces `refetchOnWindowFocus`, which is off for all queries.
- Ephemeral state (typing indicator, presence, connection status) lives in zustand stores under `src/lib/realtime/`, not
  in the query cache.
- The history is one `useInfiniteQuery` per conversation, rendered with `@tanstack/react-virtual`. When loading more at
  the top, the reading position stays put; at the bottom, the view follows new messages, otherwise a "New messages"
  notice appears.
- Sending is optimistic: the message is in the cache immediately with its client ID and is replaced by the response or
  the event, whichever arrives first. A failure stays visible on the message, with a retry.
- Keyboard shortcuts run through `@tanstack/react-hotkeys`: all of them are listed with name and group in
  `src/constants/hotkeys.ts`, components bind them with `useHotkey(HOTKEYS.…)` and display them with `useHotkeyLabel`.
  No custom `keydown` listener for keyboard shortcuts, except for arrow keys in lists and the composer's keys (Enter,
  Shift+Enter, suggestion lists). The shortcuts dialog shows all of them and records custom ones.
- `openapi-typescript` generates `src/lib/api/schema.ts` from `../server/openapi/openapi.yaml` (`npm run api:generate`),
  and `scripts/api-error-codes.mjs` generates `src/lib/api/error-codes.ts` next to it. Neither is ever edited by hand;
  Biome ignores both. `npm run api:check` fails as soon as they no longer match the API description. The WebSocket event
  types come from the same file.
- `openapi-fetch` provides the single API client `api` in `src/lib/api/client.ts`; `openapi-react-query` builds `$api`
  on top of it. Its `fetch` sets the CSRF header, aborts after `REQUEST_TIMEOUT_MS` and turns every error response into
  an `ApiError` (`code`, `error`, `requestId`, `fields`, `status`). No custom `fetch` calls, no handwritten paths,
  parameter or response types. The exception is the upload to the object store's signed URL in `src/lib/files.ts`.
- Messages are rendered by `react-markdown` with `remark-gfm`, without HTML and only with the elements of the allowed
  subset. Mentions and channel references are IDs in the text and are resolved at render time. Links open in a new tab
  with `rel="noopener noreferrer"`. `shiki` is loaded only once a code block is visible.
- The composer is a text field with Markdown. `@`, `#`, `/` and `:` open suggestion lists (`cmdk`). Slash commands come
  from the server and are executed through the API, never reimplemented in the client.
- Texts live in `src/messages/<language>.ts` as typed objects; every language must satisfy the same type, otherwise
  `typecheck` fails. Components contain no hard-coded display texts. `Intl` formats plurals, numbers, dates and lists.
  No i18n library as long as translations are maintained in the repository.
- Tailwind CSS 4 and `src/globals.css` make up the styling. Icons come from `lucide-react`, notifications from `sonner`,
  validation from `zod` (always `import * as z from "zod"`; Biome forbids the named export `z`). `motion` only through
  the components in `src/components/motion/`; respect `useReducedMotion`.
- `api` gives every HTML document a nonce and the Content-Security-Policy. The browser connects only to its own origin
  and the object store; a new destination is allowed in the server, not by loosening the policy. eval is forbidden.
  Large libraries that only one view needs are loaded on demand with `import()`.
- `api` renders public runtime values as JSON into `<script id="public-config" type="application/json">`.
  `src/lib/public-config.ts` is the only place that reads them. No `VITE_*` variables for values that differ per
  environment: one image serves every instance. Never put secrets there.
- The browser picks up new versions on its own: if the WebSocket connection or `GET /api/version` reports a different
  build, the page reloads, but never while the composer is not empty, mutations or uploads are running, dialogs are open
  or the composer has focus. At most one automatic reload per 30 minutes, so that mixed pods during a rollout do not
  cause a loop.
- Web Push runs through a service worker in `public/sw.js`. It only shows notifications and opens the app; it does not
  buffer application data.
- Biome formats and lints according to `biome.json` (rule set `recommended` including the React rules). Exceptions go
  only into `biome.json` as `overrides`, never into the code as `biome-ignore`. Effects that react to only one trigger
  while reading current values use `useEffectEvent` instead of incomplete dependency lists.

## File structure

- `src/routes/**`: route and page composition. Routes compose their content directly; no additional `XyzPage` or
  `XyzView` components under `components/`.
- Routes, URL segments and search params are always English (`settings`, `members`, `?thread=`), even if the label is
  German.
- `src/components/<area>/`: visible components by domain area, such as `layout/`, `space/`, `sidebar/`, `conversation/`,
  `message/`, `composer/`, `thread/`, `search/`, `files/`, `settings/`. Primitives live in `src/components/ui/`. One
  exported component per file; file names are kebab-case and match the component name. State and flows live next to it
  in `use-<name>.ts` hooks; the main component composes hooks and subcomponents.
- `src/types/<area>.ts`: domain types, exported through `src/types/index.ts`. Types for API data are derived from the
  schema (`Schema<"Name">`), not recreated. `src/constants/<area>.ts`: limits, mappings, fixed values. Pure logic
  without React lives in `src/lib/`.
- `src/lib/api/`: `client.ts`, `errors.ts` (`ApiError`, error catalog `ERROR_POLICIES`, `describeError`, `errorMessage`,
  `hasErrorCode`), the generated `schema.ts` and `error-codes.ts`. Read calls live in `src/lib/queries/<area>.ts` as
  `<area>Queries` with `queryOptions($api.queryOptions(method, path, init))`. `<area>Keys` exist only for prefix keys
  used for invalidation. Write calls use `$api.useMutation(method, path)` in the component's hook. Components do not use
  hand-built query key arrays.
- `tests/unit/*.mjs`: unit tests with `node --test`. Node loads the TypeScript modules directly for this, without a
  bundler: whatever a unit test loads lives in `src/lib/`, works without React, without the `@/` alias and without
  browser globals at load time, and imports its neighbors relatively with the `.ts` extension.
- Browser tests with Playwright live in `../../tests/e2e/` and run against the local cluster (`task test:e2e` in the
  repository root).

## Data flow and interaction

- Server data goes through React Query; no custom fetch effects, promise caches or revision counters. Loading, error and
  empty states are visible in every view; errors are not swallowed.
- Errors go through the `ERROR_POLICIES` catalog: it assigns each code a tone, a title and retryability. Components
  distinguish cases by `code`, never with `instanceof ApiError` or by HTTP status. A new code in the backend needs an
  entry in the catalog, otherwise `typecheck` fails. For API errors, show the `requestId` as a reference.
- `src/lib/queries/client.ts` handles errors centrally: queries retry only what the catalog marks as retryable. A
  mutation whose errors should only be reported sets `meta: { errorToast: "…" }` instead of its own `onError`.
- A render error takes down only its own area: sidebar, history, composer, thread and every floating layer each have
  their own `ErrorBoundary`.
- The connection status is visible: without a connection, the UI shows a notice, the composer stays usable, and sending
  is completed after reconnecting or marked as failed.
- Menus and selection panels use the popover components; modal layers use Dialog, AlertDialog or Sheet. No native
  `window.alert`, `window.confirm`, `window.prompt`; confirmation prompts go through `alert(...)` from
  `src/lib/alertdialog.ts`.
- User settings live in PostgreSQL and go through the API. `localStorage` (`nacho-*`, only through `src/lib/storage.ts`)
  holds only what is tied to the device: drafts, the last opened Space and conversation, column widths, custom keyboard
  shortcuts, the theme cache. Keys are separated per account and deleted on sign-out.
- Forms validate input before submitting and show field errors from `ApiError.fields` at the affected field. While
  saving, repeated submits and competing actions are blocked.
- Code comments only for complex logic that is not clear from the code alone, and then short (one line, the why instead
  of the what). `ponytail:` markers are exempt.
- Keyboard operation, visible focus, `label` for form fields and ARIA live regions for status messages are mandatory.
  New messages are announced to screen readers without moving focus. Color alone carries no information. Escape always
  closes the topmost layer.

## Design system

The style reference with all tokens, roles and rules is in `DESIGN.md` next to this file.

- Typography only through the roles defined there; no `text-xs`, `text-sm`, `text-[13px]` and no arbitrary values for
  `leading`, `tracking`, `font`, `rounded` or `shadow`.
- Spacing only from the scale defined there.
- Colors only through semantic tokens, no `#hex`, `rgb()` or `hsl()` values. The theme is set on `html[data-theme]`; no
  custom fixed light/dark colors, no `next-themes`.
- `npm run lint` checks this with `scripts/check-design.mjs`; exceptions only as `ALLOW` in the script.

## Verification

- New interaction steps get a step in the browser test. The test checks flows between people (sending, typing indicator,
  read state, mentions) with two signed-in browser contexts.
- The browser test accesses elements only through `data-testid`, roles, ARIA attributes and `data-*` states, never
  through CSS classes. Keycloak's pages, which carry no `data-testid`, are the only exception: only
  `../../tests/e2e/support/keycloak.ts` accesses them, through the fixed IDs of their forms.
- Run `npm run format` before committing. `npm run typecheck`, `npm run build`, `npm run test:unit`, `npm run lint` and
  `npm run api:check` must be green (`task web:check` in the repository root). No `any`, no `@ts-ignore`.
