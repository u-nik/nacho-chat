# Web Client: AGENTS.md

This guide applies to all changes under `apps/web/`. The rules in `../../AGENTS.md` apply in addition. Paths in this
document are relative to `apps/web/` unless stated otherwise. Keep existing versions and patterns; introduce new
libraries only if the existing ones and the platform do not cover the need.

The reasoning behind this stack is in `../../docs/specification.md`, section 5.12.

Status: milestones M0 to M4 are done: sign-in, API client, realtime connection and design system, the app shell with
Space rail and sidebar, Spaces, members, invitations, settings and profile, plus the chat: the single call on startup,
channels (create, browse, manage, leave, delete), direct messages, the virtualized history, the composer with drafts
that follow the person to every device, sending, editing and deleting, read states and counters, and the events for them; since M3 threads in their own column,
reactions with an emoji picker, mentions and slash commands with suggestion lists in the composer, typing indicator,
presence, keyboard shortcuts with the shortcuts dialog, the quick switcher, resizable columns and syntax highlighting;
since M4 files with upload, scan status and thumbnail, search, notifications in the browser and through Web Push with
the service worker `public/sw.js`, the notification level per conversation and pictures as avatar and icon; since v0.27
the layout for smartphones and touch screens. There is `sonner` with `meta.errorToast`, `alert(...)` from
`src/lib/alertdialog.ts` and the components Dialog, AlertDialog, Sheet, DropdownMenu, Popover, Command, Resizable,
Switch, Checkbox, Textarea, NativeSelect, since v0.64 Tabs and since #258 Tooltip. This document describes the target. Whatever it names but nobody needs up to
M4 is missing from the code: `src/components/motion/`.
Whoever needs one of these first introduces it and does not rely on it already working.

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
  reloaded. This replaces `refetchOnWindowFocus`, which is off for all queries but the connected applications: no event
  tells of them, and the person connects one in another tab. Queries that fetch nothing from the
  server (syntax highlighting, formulas, emoji data) are listed in `LOCAL` in `src/lib/realtime/cache.ts` and are not reloaded
  then.
- A state that a view anchors something to when it opens (a thread's read state for the "New" divider) is discarded on
  an event if nobody is showing it at the moment, not just marked as stale: otherwise a view with `useSuspenseQuery`
  would show the old one first.
- The counters of the Spaces (`unreadQueries.counts`) are written by hand only through `writeUnread` in
  `src/lib/queries/unread-counts.ts`: `dataUpdatedAt` there says when the server last answered, not when the page last
  wrote. `countUnread` asks for it, because an answer that has just arrived may include a new message already; whoever
  wants to know whether the page has written since compares `cacheStamp`.
- Ephemeral state (typing indicator, presence, connection status) lives in zustand stores under `src/lib/realtime/`, not
  in the query cache. What an event does not revoke expires there on its own: the server does not say that it no longer
  knows anything about someone. The rule for this is a pure function in `src/lib/` with a unit test (`typing.ts`,
  `presence.ts`); the store only sets the timer.
- Only `src/lib/realtime/signals.ts` sends what the client reports over the connection. It batches and throttles every
  report (`FOCUS_SIGNAL_*`, `PRESENCE_WATCH_PACE_MS` in `src/constants/chat.ts`) so that no interaction, not even a held
  keyboard shortcut, reaches the connection's limit (`docs/specification.md` 5.8). A new signal gets its rate there and
  a unit test that counts it.
- The history is one `useInfiniteQuery` per conversation, rendered with `@tanstack/react-virtual`. When loading more at
  the top, the reading position stays put; at the bottom, the view follows new messages, otherwise a "New messages"
  notice appears. A view at the bottom stays pinned there until something moves it up (`pinned` in
  `use-history-scroll.ts`); its distance from the end at a scroll event does not tell, because the next message has
  often arrived by then. What sends the view somewhere goes through `goToEnd` or `goToMessage` there, never straight
  through the virtualizer.
- A thread's replies are a slice of the same kind, one `useInfiniteQuery` per thread, with all loaded rows in the
  document. Both slices move through `showSliceAt` (`src/lib/queries/messages.ts`): to the page around a linked message
  or reply (`aroundParam`; for a reply once more by its bound, `aroundBefore`, if the thread outgrew that page before
  the answer) and to the end. Only at the end of the thread does the view follow new replies; at the end of a slice
  that stops earlier, the next page is added below and the reading position stays.
- Both slices keep at most `HISTORY_PAGES_MAX` pages (`HISTORY_WINDOW` in `src/lib/messages.ts`): a page loaded at one
  end drops the one at the other, and the reading position stays put. Without its newest page a slice no longer reaches
  the end: new messages do not join it, the jump to the end is offered even with nothing unread and loads it afresh, and
  the view follows what is added at its bottom only while the slice reaches the end of the conversation. Whatever a view
  remembers per row (measured heights) goes with the row, and a thread holds its place by a reply, not by its distance
  from an end. When its view goes, a slice sheds its pages (`trimUnlessShown` in `src/lib/queries/changes.ts` with
  `latestPage`): its newest stays, or nothing if it no longer reached the end.
- What is the person's own about a message (unread replies in a thread they follow) is not in the message: an event
  carries the same message to everyone. The history joins it from a query of its own (`useUnreadReplies`) and says
  with `data-thread-marks` whether that has loaded: a browser test waits for it before it expects a mark to be absent.
  Whatever reloads that query on a change goes through `reloadShownOrDrop` (`src/lib/queries/changes.ts`): if nobody
  shows it, or the history closes before the answer, it is dropped instead of marking from memory the next time. The
  hook's own fetches (on appearing, paging, "Try again", the browser coming back online) do not; the cases in which
  old marks still show are in `docs/specification.md` section 9.
- Where a forwarded message comes from depends on who reads it (`forwarded.origin`), so an event leaves it open:
  `undefined` in the cache, while `null` in an answer means that this person cannot read the original. `keepOrigin` in
  `src/lib/messages.ts` keeps what an answer said, and the block asks for the one message where nothing is known. What
  shows a message in one line takes its text from `said` (`src/lib/forwarding.ts`): without a comment, that is the text
  it forwards.
- What the person saved for later is their own as well: the marks of a Space are one query (`savedQueries.marks`), which
  the sidebar holds for as long as the Space shows, and `useSavedMarks` hands them to the rows. While it has not loaded,
  no message counts as saved; `nav-saved` says with `data-count` that it has, and a browser test waits for that. Whoever
  changes an entry puts the answer into every query that holds it and reloads them (`adoptSaved`, `dropSaved`).
- The text of a self-deleting message is in no query, no storage and no cache: `useSelfDeleting`
  (`src/components/message/use-self-deleting.ts`) asks for it on a click, keeps it in its own state and lets go of it
  when the time is over. Do not pass it on: not through a mutation's variables or result, not to a store, not to a
  component that remembers it. `MessageBody` takes it with `passing`, which leaves out or clears what remembers a text
  by its content (the highlighted code, the query of a formula, the cache of the Markdown reader). What a message of
  this kind says elsewhere comes from `withoutText`. For which messages the time of this person runs is one query per
  Space (`openingQueries.own`); how many have opened one of their own is another. The composer's choice is kept per
  composer in the browser's storage (`src/lib/self-deleting-store.ts`), next to the draft and not in it: it must follow
  the text through a reload, into another tab and past a message that failed, or that text would go out as an ordinary
  message.
- The activity (`src/lib/queries/activity.ts`) has no event of its own. Whatever may change it calls
  `reloadActivitySoon`, which gathers what arrives and reloads the lists on screen once, within a second and at a
  different moment in every browser. Its counter in the sidebar counts mentions alone: it reloads only if one may have
  come or gone (`mentions`, `mentionsMayBeGone`), so that a reaction costs a request only while somebody looks at the
  list. `nav-activity` says with `data-unread` that the counter has loaded; a browser test waits for that. An entry has
  the time at which it was reported, a moment after its message: a test that expects an order waits for each entry
  before it causes the next.
- The list of all direct messages (`src/lib/queries/directs.ts`) holds only what was said last in each; names,
  participants and counters come from the conversations of the Space (`directEntries` in `src/lib/directs.ts`). It has no
  event of its own: `applyMessage` writes what it places in a history into it as well (`applyDirect`). `DirectRow` is
  memoized, because the list shows every direct message at once: what it is given has to stay the same object until it
  changes. The keyboard shortcuts read the order from the list on screen (`src/lib/directs-in-view.ts`), never from the
  cache: search, "Unread only" and an order that waits exist only there. The panel registers for them, not the list: it
  is there also while the list loads or has failed.
- Whatever is read from the virtualizer or from the DOM (such as "at the end", the visible range, a scroll position) is
  not an effect dependency: React learns nothing about a change there, and the effect would run with the old value or
  not at all. Such values go into React state (`useState`) in the scroll or measure handler and only from there into
  dependency lists.
- Sending is optimistic: the message is in the cache immediately with its client ID and is replaced by the response or
  the event, whichever arrives first. A failure stays visible on the message, with a retry.
- Files on the composer live in the zustand store `src/lib/attachment-store.ts`, per composer; the rules for them (what
  is accepted, how an upload progresses, when sending is allowed) are pure functions in `src/lib/attachments.ts`. An
  upload keeps running when the person switches conversations: it therefore writes only to the store, never to a
  component's state. Images and downloads point to the address the API gives on the file (`url`), never to one of the
  object store: the API checks on every request who is asking and then redirects. Files hold up the reload to a new
  build; before that, `dropOrphanedAttachments` (`src/lib/queries/attachments.ts`) discards those on conversations that
  no longer have a composer and aborts their uploads.
- Only `src/lib/clip-recorder.ts` asks for microphone and camera outside a call, and only after a click
  (`docs/specification.md` 3.7). It holds the one recording of the tab and lets go of the devices in every way a
  recording ends; whatever else has to end one calls `endClip` with the reason. The formats, names and reasons are pure
  functions in `src/lib/clips.ts`; `finishedClip` (`src/lib/clip-file.ts`) adds what a browser leaves out of a
  recording. A format joins the list there only once a clip of it plays in Chromium, Firefox and WebKit. Clips hold up
  the reload like files.
- Audio and video of messages play only in `MediaPlayer` (`src/components/files/`), never through `autoPlay`:
  `src/lib/playback.ts` knows what plays in the tab and stops it for the next one. The row of the history that plays
  stays rendered however far it is scrolled away (`withPlayingRow`): taken out of the page, it would fall silent. That
  holds only as long as the history has its page loaded.
- An avatar and a Space's icon are shown by `Avatar` and `SpaceIcon` with the address the API gives (`avatarUrl`,
  `iconUrl`); without a picture, or if it does not load, initials or an emoji appear. `preparePicture` from
  `src/lib/picture.ts` first converts a chosen picture to a square; it is sent with `pictureBody` through `$api`.
- Keyboard shortcuts run through `@tanstack/react-hotkeys`: all of them are listed with name and group in
  `src/constants/hotkeys.ts`, components bind them with `useHotkey(HOTKEYS.…)` and display them with `useHotkeyLabel`.
  No custom `keydown` listener for keyboard shortcuts, except for arrow keys in lists and the composer's keys (Enter,
  Shift+Enter, arrow up in the empty field, suggestion lists, Tab in a table, Enter on a selected formula). The shortcuts
  dialog shows all of them and records custom ones; the arrow up it names as fixed. Every layer that takes focus opens
  its own scope through `HotkeyScope` (built into `Dialog`, `AlertDialog`, `DropdownMenuContent` and
  `PopoverContent`): shortcuts meant to work in it are bound by a component inside it. A popover that merely runs
  alongside a text field turns this off with `keepsHotkeys={false}`.
- A custom binding of one key press needs Ctrl or Meta; Alt is enough only with a key that types nothing
  (`needsModifier` in `src/lib/shortcuts.ts`). A sequence of two presses may also start with a key that types a
  character (`isSequenceStep`, `recordingProblem`): it then fires only outside text fields, which `declaredFor` in
  `src/lib/hotkeys.ts` hands to the library for shortcuts that declare `ignoreInputs`. Only what `findConflicts` reports
  as free is accepted, prefixes of sequences included; this also applies to the default on reset, because
  `resetCustomHotkey` checks nothing itself. Recording intercepts the keys at the document (Escape, Tab and Shift+Tab end
  it, Backspace removes the last key or the binding): whatever should stay keyboard-operable in the meantime gets the key
  before it, from a listener on the window that stops it there (Enter and Space on "Cancel").
- Custom bindings go through `useAccountHotkeys`: on the device, or with "Use my shortcuts on all my devices" as the
  client setting of the account (`hotkeys-mac`, `hotkeys-other`; `clientSettingQueries`), with a copy on the device.
  The switch belongs to the device: every tab follows a change of it or of the copy from another tab (`storage` event)
  and, with the switch on, loads the account's bindings anew. Whatever `useAccountHotkeys` awaits for the account checks
  afterwards that its session still holds.
  A client setting is for what follows the person to every device without meaning anything to the server; a setting
  the server or other people read belongs on the account or the membership. One that is a single choice goes through
  `useClientSetting`. A key is never deleted and counts against
  the account's 20 for good: a changed format keeps its key and reads what is stored there leniently, as
  `sanitizeHotkeys` does.
- Whoever switches to a conversation by keyboard calls `requestComposerFocus` from `src/lib/composer-focus.ts` first:
  its composer takes focus as soon as it is in place. A dialog that was open at the time passes focus on with
  `grantComposerFocus` when closing, instead of taking it back. Likewise, the search field of the open search registers
  with `src/lib/search-focus.ts`: the search shortcut then leads into the field instead of reopening the search empty.
- If the element with focus disappears, focus does not fall to the start of the document. A list that rows disappear
  from, and a view whose error display gives way to loading on retry, sit inside `FocusKeeper` (`keepFocusIn` from
  `src/lib/focus.ts`): focus goes to the same spot in the next row or to whatever is there after loading. `Dialog` and
  `AlertDialog` return it on close to the element that had it before, even if a state opened them; for a menu item, to
  the menu's button (a menu shown as a sheet names it with `data-menu-of`). A dialog whose button can disappear while
  it is open, with a permission for example, names an area with `fallbackFocus`: focus then goes to its first usable
  element, or to the area itself (`tabIndex={-1}`). `alert(...)` takes it as an option.
- `openapi-typescript` generates `src/lib/api/schema.ts` from `../server/openapi/openapi.yaml` (`npm run api:generate`),
  and `scripts/api-error-codes.mjs` generates `src/lib/api/error-codes.ts` next to it. Neither is ever edited by hand;
  Biome ignores both. `npm run api:check` fails as soon as they no longer match the API description. The WebSocket event
  types come from the same file.
- `openapi-fetch` provides the single API client `api` in `src/lib/api/client.ts`; `openapi-react-query` builds `$api`
  on top of it. Its `fetch` sets the CSRF header and reads the body itself: if the response including its body has not
  arrived after `REQUEST_TIMEOUT_MS`, the error is `timeout`; if it breaks off, `network`, before as well as after the
  headers (only the exports pass `streamedRequest`: their body arrives bit by bit, and the deadline applies up to the
  headers). It turns every error response into an `ApiError` (`code`, `error`, `requestId`, `fields`, `status`). No
  custom `fetch` calls, no handwritten paths, parameter or response types. The exceptions are the upload to the object
  store's signed URL in `src/lib/files.ts` and the report of the script in `index.html`, which runs where this client
  could not start.
- Messages are rendered by `react-markdown` with `remark-gfm`, without HTML and only with the elements of the allowed
  subset. Which syntax the parser reads is defined in `src/lib/markdown-syntax.ts`, headings, tables and formulas with
  their limits in `src/lib/markdown-structure.ts` next to it. The server reads the same ones for notifications, keywords
  and link previews (`internal/linkpreview/structure.go`); both test the cases in its `testdata/unstructured.json`.
  Whoever needs to know where code is in a text asks `codeRanges` there (same parser, same syntax) and never interprets
  fences and backticks on their own. Rendering is preceded by `readMarkdown`: a text whose tree goes too deep or on
  which the parser fails is shown as text and never passed to `react-markdown`, because its path to the element is
  recursive and fails on someone else's text that nests on purpose.
  The page never reads texts over `MARKDOWN_SYNC_LENGTH` itself, because a crafted one costs seconds there. Rendering
  asks `src/lib/markdown-reader.ts`, which hands them to a worker with a time limit (`useMarkdownReading`); until its
  verdict, the text is shown as text. Summaries of other people's texts, such as lists of threads or notifications, ask
  `knownCodeRanges` instead of `codeRanges`: of whatever nobody has read there yet, it reads only the beginning.
  `codeRanges` is reserved for whatever sends a text back to the server (editing, sending). Mentions and channel
  references are IDs in the text and are resolved at render time. Links open in a new tab with `rel="noopener noreferrer"`. `shiki` is
  loaded only once a code block is visible, and runs only in a worker with a time limit, because a rule can get stuck
  on someone else's code: the page asks `highlight` in `src/lib/highlight-runner.ts` and never imports
  `src/lib/highlight.ts` except as a type. The page loads the rules of a language (`import()` in
  `src/lib/highlight-languages.ts`, one file per language) and hands them to the worker, which may load nothing. A
  block that takes too long stays plain. The colors are the `--code-*` tokens and arrive as a style on the element,
  never as `<style>` or HTML.
- A formula counts as code: `codeRanges` covers it, so nothing in it becomes a mention, an emoji or a keyword. It is
  drawn only through `Formula` (`src/components/message/formula.tsx`), which asks a worker with a time limit
  (`src/lib/formula-runner.ts`); KaTeX is imported in `src/lib/formula.ts` alone, which runs in that worker. What comes
  back is a tree of elements from the lists in `src/lib/formula-tree.ts` (`isFormulaElement`), never HTML. A new
  command that a browser does not draw is translated in `src/lib/formula.ts`, and a new element or attribute goes into
  those lists.
- The composer is a rich-text field, or a text field with Markdown where the account chose it (client setting
  `composer`, `useComposerMode`, anything but `"markdown"` is rich text; `docs/specification.md` 3.7). `@`, `#`, `/`
  and `:` open suggestion lists (`cmdk`) in both. Slash commands come from the server and are executed through the
  API, never reimplemented in the client. While an input method (IME) is composing a character, all keys belong to it:
  every `keydown` handler of a text field that interprets Enter, Escape or arrow keys first asks `isComposing` from
  `src/lib/composer.ts`.
- The rich-text field is a second view of the field's text with names: `useRichField` hands the editor the text and
  its ranges and gets back text and ranges, and everything after it (drafts, `encodeMentions`, commands, the counter)
  stays as for the text field; every field that edits a message's text uses it. Lexical is loaded only through
  `src/lib/rich-text/controller.ts` (`import()` in `use-rich-field.ts`): no other component or hook imports `lexical`,
  `@lexical/*` or `src/lib/rich-text/` except the Lexical-free types in `view.ts` (Biome's `noRestrictedImports` holds
  this; `use-rich-field.ts` itself, which it exempts, imports the controller only as a type and through `import()`).
  Markdown is read and written only by the bridge in `src/lib/rich-text/` (`readField`, `writeField`), never by
  Lexical's own converters: what is not changed is written back as it was spelled, and `tests/unit/rich-text.test.mjs`
  holds the corpus that proves it; a new construct of the subset goes into that corpus. A part that does not read back
  as written is escaped further on its own (`PASSES` in `write.ts`); an unchanged part is written anew only where it
  meets a part it did not meet in the read text, every part only when nothing else reads back; emoji names stay as
  typed and addresses (outside the text of a link) keep where they lead in every escaping. The editor's key handlers let
  the shortcuts list decide: they prevent the default of no key the app's hotkeys handle (`ignoreDefaultPrevented`),
  and formats come only from the toolbar, its shortcuts and typed Markdown.
- In the rich-text field an emoji of the Space is a unit (`EmojiNode`) exactly where sending writes its token:
  `$settleEmoji` in `src/lib/rich-text/editor.ts` asks `emojiPlaces` from `src/lib/mentions.ts`, and nothing else
  decides it. Whoever shows the field hands it what its text is sent with (`emoji` and `broadcast` of `useRichField`),
  in an edit the emoji the message names first (`editEmoji`). The editor holds only names; `rich-text-field.tsx` draws
  the pictures into its elements with `CustomEmojiImage`.
- The composer is one line high until someone writes in it: `useComposerActive` decides it, with the rule in
  `src/lib/composer-activity.ts` (`docs/specification.md` 3.16). It follows the focus events React passes up, from menus
  and popovers too: whatever belongs to the composer therefore stays inside its form in the tree, or keeps it open like
  its dialogs (`held`). An open menu or popover anywhere on the page delays the way back, found by its `data-slot`. A
  button that keeps the on-screen keyboard open prevents the default of `mousedown`.
- Whether Enter sends (composer) or saves (editing a message) comes only from `useEnterSends`: with a mouse or a
  trackpad always; on a touch screen (`pointer: coarse`) Enter starts a new line and the button sends, until a key press
  with a modifier shows a hardware keyboard (`enterSends`, `revealsKeyboard` in `src/lib/composer.ts`). The window's
  width decides nothing about it.
- `cmdk` only through `src/components/ui/command.tsx`: `vimBindings` is off there, because otherwise Ctrl with J, K, N
  and P intercepts the app's keyboard shortcuts. A list gets its name through the `label` prop on `CommandList`; cmdk
  sets `aria-label` and `id` itself and overrides whatever is passed to it. Whoever refers to the list from outside
  (`aria-controls`, `aria-activedescendant`) therefore reads its `id` from the element.
- The composer holds names, the stored text holds IDs (`<@…>`, `<#…>`, and `<:…>` for an emoji of the Space, `:name:` in
  the field's text). Translation happens only in `src/lib/mentions.ts` (`encodeMentions`, `decodeMentions`) and, for the
  emoji, `src/lib/custom-emoji.ts` (`encodeCustomEmoji`); no component builds or reads IDs itself. They are rendered
  through the Markdown plugin `markMentions` and the `Mention` component. The channels a message refers to that the
  person's list does not know are looked up together, one call per message (`conversationQueries.references`). Its
  key is its own, not under the lists of channels: those reload with every change to any public channel in the whole
  Space, a lookup only with a change to one of its channels (`referencesTo`). Nothing is translated inside code
  (`codeRanges` from `src/lib/markdown-syntax.ts`), and a command whose arguments know no mentions receives the text
  as typed (`commandText`).
- The emoji of a Space come from its list (`customEmojiQueries.list`, `docs/specification.md` 3.28): the picker shows
  them in a tab of their own only where an emoji goes into a message or becomes a reaction (`spaceEmoji`), never for an
  icon or a workflow. A message shows them from `Message.customEmoji` (`CustomEmojiImage`), a reaction through
  `ReactionEmoji`. Only `CustomEmojiImage` decides whether an animated one moves: from "Play animated emoji" (client
  setting `animated-emoji`, `AnimatedEmojiSettingProvider`) and the system's reduced motion; a place that shows many to
  choose from, or one next to a name, holds it still with `moving`. Whatever passes such an emoji on by hand passes
  `animationUrl` on as well: it is optional in the types, and nothing complains about a missing one.
- The keywords of a person (`docs/specification.md` 3.14) are highlighted by `keywordMarker` with the rules in
  `src/lib/keywords.ts`: what a word is, and that code, addresses and mentions do not count. The server decides with the
  same rules whom a message notifies (`apps/server/internal/chat/keywords.go`), so both read the cases in
  `apps/server/internal/chat/testdata/keywords.json`: a rule changes in both places and gets a case there. Components
  take the set from `useKeywordSet`, never the list from the API.
- Emoji come from `emojibase-data` through `src/lib/emoji.ts`, each with its skin tones. The tone an account prefers is
  `emojiSkinTone` in the profile (`skinToneOf`); only `inSkinTone` applies it, for the picker and for the list after
  `:`. The other tones of one emoji open next to it after a long press, a right click or the shortcut `emoji.skinTones`
  (`useSkinVariants`); the buttons only say which emoji have some (`data-toned`). Where the person picks an emoji,
  reactions are compared by `emojiKey` from `src/lib/reactions.ts`, as the server compares them, never as text: a
  message may carry "❤" where the picker offers "❤️". An event and the take-back of one's own reaction name the spelling
  the message shows and change only that entry.
- A list whose matches the server searches asks only once the typing has rested (`useSettled` from
  `src/lib/use-settled.ts`, `SEARCH_SETTLE_MS`): a burst of typing is one call, and the query function passes its
  `signal` on, so that React Query aborts the call for the previous input. It keeps showing the previous matches while
  typing continues (`keepPreviousData`), but only as far as they still match what was typed (`stillMatching`): Enter
  must not insert anything unrelated to what was typed. "Browse channels" is the exception: its search goes into the
  address first and waits for that (`CHANNEL_SEARCH_DELAY_MS`).
- Resizable columns come from `src/components/ui/resizable.tsx` with `usePanelLayout`. The library also sets a column's
  `id` as `data-testid`: it therefore ends in `-column` and matches none of our own IDs. Its inline `touch-action:
  pan-y` would turn off pinch-zoom; the wrappers override it (`touch-auto!`), and only the separator keeps the finger.
- Texts are ICU messages in `src/messages/<language>.json`, with English as the source (`../../docs/specification.md`
  5.12). `scripts/messages.ts` turns them into typed functions in `src/messages/generated/`, which nobody edits or
  commits; components get them through `useMessages` alone and contain no hard-coded display texts. A new or changed
  text goes into `en.json` and `de.json`; the other languages come from translators. If the placeholders of a text
  change, delete it from the other languages: they show the English one until it is translated again.
  - One message is a whole sentence. A sentence is never put together from pieces, because another language orders them
    differently: a condition chooses between two messages (`due`, `dueMore`), a count is a `plural` inside the message,
    and a word that depends on a case a `select`. Where a picture stands inside a sentence, `textAround`
    (`src/lib/texts.ts`) says what comes before and after it.
  - A group of texts of which only some name a value, such as the limit in `too_long`, is looked up through `textWith`.
  - A number is `{max, number}` or a `plural`, never a string the component has formatted. Dates come as text from
    `src/lib/format.ts`. Inside a `plural`, `#` is the number: a channel is `'#'{name}` there.
  - An apostrophe is `’`: a straight one right before a placeholder quotes it, and the generator refuses that.
  - Keys consist of letters, digits and underscores; translation tools take a dot as a level. An identifier of the API
    with a dot or a colon (`message.deleted`, `messages:read`) leads over these levels, through `textAt`
    (`src/lib/texts.ts`): one without a text does not compile. `findText` is for what a later server may send that this
    client does not know, and says when there is no text.
  - The page loads one language, so nothing imports a module of `src/messages/generated/` directly. Outside React,
    `messagesFor` gives the texts on show as long as those of the language asked for are not there. Only a page that
    shows nothing yet waits for a language (`startMessages`).
- Tailwind CSS 4 and `src/globals.css` make up the styling. Icons come from `lucide-react`, notifications from `sonner`,
  validation from `zod`, always as `import * as z from "@/lib/schema"`: the module turns off the eval probe that the
  browser would otherwise report as a CSP violation. Biome forbids the direct import. Motion comes from CSS: the
  keyframes and animations of `src/globals.css` with the tokens, and transitions (DESIGN.md, Focus and motion). That
  is enough as long as nothing has to move when it leaves the page or be measured while it moves; only then `motion`,
  through the components in `src/components/motion/` and with `useReducedMotion`.
- `api` gives every HTML document a nonce and the Content-Security-Policy. The browser connects only to its own origin
  and the object store; a new destination is allowed in the server, not by loosening the policy. eval is forbidden.
  Large libraries that only one view needs are loaded on demand with `import()`.
- `api` renders public runtime values as JSON into `<script id="public-config" type="application/json">`.
  `src/lib/public-config.ts` is the only place that reads them, besides the script in `index.html` that reports an error
  when the bundle cannot start. No `VITE_*` variables for values that differ per environment: one image serves every
  instance. Never put secrets there.
- The browser picks up new versions on its own: if the WebSocket connection or `GET /api/version` reports a different
  build, the page reloads, but never while the composer is not empty, mutations or uploads are running, dialogs are open
  or the composer has focus. At most one such reload per 30 minutes, so that mixed pods during a rollout do not cause a
  loop. A page that shows nothing yet because the texts of its language did not load counts its own, by the same rule
  (`startMessages`).
- Until a tab reloads, pods of a newer build serve the chunks it loads on demand from the object store, for as long as
  they lie there: at least 90 days after a pod of its build last published them. Pods of the older build serve those of
  a newer document (`docs/specification.md` 5.12). For this, every file the build writes under
  `assets/` carries the hash of its content in its name as Vite writes it (`<name>-<hash>.<extension>`, at most 128
  characters), lies directly there and has at most 8 MiB. `api` refuses to start with a file whose name is not of that
  form or that is too large; whether the hash is that of the content, it cannot tell, so never write such a name by
  hand. A file with a fixed name goes into `public/`, outside `assets/`.
- Notifications run through a service worker in `public/sw.js`, for Web Push and for the open pages alike. It is the
  only place that shows a notification, so that several tabs show one; it sets the number on the app's icon, marks one
  as read on its action, closes those of what the person has marked as read and opens the app on click. It does not
  buffer application data and answers no fetch from the page. It is plain JavaScript without a build step and without
  imports; it asks the API for what it shows and whether the person wants it, at the moment it shows it
  (`docs/specification.md` 3.14). Only `src/lib/browser-notifications.ts`
  talks to it and to the browser's notifications (`Notification`, `PushManager`, the app's badge); the rules for this
  (when to ask the worker, when to play the sound, when to subscribe, what the badge counts) live without the browser in
  `src/lib/notifications.ts`. The page and the worker count the badge the same way (`badgeCount`, `BADGE_KINDS`); only
  the installed app asks for it, paced by `reloadBadgeSoon`, and a tab only clears it once nothing is unread
  (`use-app-badge.ts`). The page tells the worker five things (`WorkerNotice`: what it has heard about with what it
  knows of the switches, what it has heard about where the browser shows nothing, who is signed in, that what is
  shown may have been read, the sign-out); for what it heard about, the worker confirms at once through a
  `MessageChannel` that it took it (`taken`) and then answers whether it showed a notification and whether it should
  sound (`WorkerVerdict`), and the page plays the sound only then
  (`src/lib/notification-sound.ts`, the file in `src/assets/`). The worker asks the page one thing (`WorkerRequest`:
  open a message), and the page opens only on the worker's word. The worker's state is notification keys and timestamps
  and whether it has put a number on the app's icon, never content; what it does, it does one after another (`inTurn`),
  and it paces what it shows for the pages. It orders nothing by the message ID: notifications do not arise in that
  order. A notification's key is the ID of its message; a reminder of a saved message has the moment behind it
  (`keyOf`), because it stands beside what the message itself notified about and can come again. The page and the worker
  change together, but each understands the other of the previous build: the worker keeps
  accepting what such a page sends (it reports with `seen` and shows its notifications itself), and a page whose request
  is not confirmed in time reports with `seen` too and has the browser fetch the current worker
  (`registration.update()`). The browser asks for permission only on a click by the person.
- In the desktop app (`apps/desktop`, `docs/specification.md` 3.16, 5.12) there is no service worker and no push: the
  page has the app show notifications and set the number on its icon. Only `src/lib/desktop.ts` talks to the app
  (`window.nachoDesktop`); what passes between them, and what the page checks of it, is in
  `src/lib/desktop-protocol.ts`. What the app shows (`src/lib/desktop-notifier.ts`) follows the rules of the worker's `decide`
  (`desktopSwitches`, `desktopNoticeText` in `src/lib/notifications.ts`; for quiet times `isQuiet` and `cameBeforeEnd` in
  `src/lib/quiet.ts` and `quietTimeOf` in the worker): whoever changes one changes the other. The bridge stays at
  `version: 1` for as long as pages of an earlier build may run in an app; something new is a member of its own, which
  the page checks for before it uses it.
- Whether the account is quiet (a pause, or outside its working hours; `docs/specification.md` 3.14) the server says, in
  `quietTime` of the account; the client computes no working hours. `src/lib/quiet.ts` reads it, and whatever makes
  itself heard asks: the worker and the desktop app fetch the account at that moment and take the answer as it is,
  whatever the device's clock says, and so does the reminder in an open window where the cache says that it is quiet; the
  ringing of a call asks `mayDisturb` with the account in the cache, where a quiet time ends only once the server has said
  so. What came before the end is never caught up on. No event says
  that a quiet time begins or ends by itself: `useAccountClock` loads the account again then, and it names the time zone
  of the browser until the person has chosen one, when the tab starts or comes to the front and never in answer to a
  change (two devices in two zones would take it from each other in turn).
- Only `src/lib/passkeys.ts` talks to `navigator.credentials` (`docs/specification.md` 5.3): it turns the server's options
  into the browser's and the answer into JSON, and says why there is no passkey (`PasskeyProblem`). The browser asks for
  one only on a click by the person, and whoever leaves the page or the dialog calls it off (`AbortSignal`).
- The client is installable (`docs/specification.md` 3.16, 5.12). `public/manifest.webmanifest`, the icons in `public/`
  and the `theme-color` values in `index.html` are written by `scripts/app-manifest.mjs` (`npm run app:generate`) from
  the logo and the tokens, never by hand; `npm run lint` fails if they no longer match. `api` puts the installation's
  name into the manifest. The browser's offer to install (`beforeinstallprompt`) and the display mode are read only in
  `src/lib/browser-install.ts`, which listens from the start of the page (`main.tsx`); which way applies is
  `installWay` in `src/lib/install.ts`.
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
  without React lives in `src/lib/`. `src/assets/`: files the bundle imports and serves under a hashed name, such as
  the sound of a notification; what must keep its address (`sw.js`, the badge of a notification) lies in `public/`.
- `src/lib/api/`: `client.ts`, `errors.ts` (`ApiError`, error catalog `ERROR_POLICIES`, `describeError`,
  `hasErrorCode`), the generated `schema.ts` and `error-codes.ts`. Read calls live in `src/lib/queries/<area>.ts` as
  `<area>Queries` with `queryOptions($api.queryOptions(method, path, init))`. `<area>Keys` exist only for prefix keys
  used for invalidation. Write calls use `$api.useMutation(method, path)` in the component's hook. Components do not use
  hand-built query key arrays.
- `tests/unit/*.mjs`: unit tests with `node --test`. Node loads the TypeScript modules directly for this, without a
  bundler: whatever a unit test loads lives in `src/lib/` or `src/constants/`, works without React, without the `@/`
  alias and without browser globals at load time, and imports its neighbors relatively with the `.ts` extension. If a
  test needs the cache itself, it creates a `QueryClient` from `@tanstack/react-query` (`tests/unit/changes.test.mjs`);
  the module under test imports only types from there. If it needs a web worker, it takes the stand-in from
  `tests/unit/support/web-worker.mjs`. The only exception to the location is `tests/unit/sw.test.mjs`:
  the service worker is not a module and runs there in its own context (`node:vm`) with stand-ins for everything the
  browser gives it.
- Browser tests with Playwright live in `../../tests/e2e/` and run against the local cluster (`task test:e2e` in the
  repository root).

## Data flow and interaction

- Server data goes through React Query; no custom fetch effects, promise caches or revision counters. Loading, error and
  empty states are visible in every view; errors are not swallowed. Only the suggestion lists on the composer
  (`use-suggestions.ts`) may stay silent: they help with writing, and the text goes out without them too. So may the
  lookup of a single member for a name within a message or the history: a mention the message does not name keeps its
  text (`MemberReference` in `mention.tsx`), and the start of a channel leaves out the line about its creator
  (`use-creator.ts`, `docs/specification.md` 3.16). A caption is not worth an error notice in the history. A search whose
  response is pending shows that instead of reporting "no results". The only exception to counting is `noteChange` in
  `src/lib/queries/changes.ts`: it records in the cache what arrived for a query and could not be written there,
  because nothing is stored yet or what is stored does not show it (`docs/specification.md` 5.12). No second such place is added. `watchMuting` in `src/lib/queries/muting.ts` is not
  counting: per conversation list, it only remembers which conversations the list last showed as muted, to detect a
  change, however the new state arrives. `watchScheduledFailures` in `src/lib/queries/scheduled-failures.ts` does the
  same for the failed messages of a list of scheduled messages.
- Errors go through the `ERROR_POLICIES` catalog: it assigns each code a tone, a title and retryability. Components
  distinguish cases by `code`, never with `instanceof ApiError` or by HTTP status. A new code in the backend needs an
  entry in the catalog, otherwise `typecheck` fails. For API errors, show the `requestId` as a reference.
- `src/lib/queries/client.ts` handles errors centrally: queries retry only what the catalog marks as retryable. A
  mutation whose errors should only be reported sets `meta: { errorToast: "…" }` instead of its own `onError`. If a
  code's title is too general in one place (such as `limit_reached`), `meta.errorTexts` or `overrides` on `ErrorNote`
  names the more specific text.
- After a mutation, the new state is there immediately: its response is written into the query cache (`setQueryData`,
  helpers in `src/lib/lists.ts` and `src/lib/spaces.ts`); reloading happens only in the background. No `await` on
  `invalidateQueries` before the view moves on. After an error, the affected list reloads: usually someone else has
  changed the state in the meantime.
- A render error takes down only its own area: sidebar, history, composer, thread and every floating layer each have
  their own `ErrorBoundary` (`Area`); `FormDialog` and `AlertDialogHost` bring their own.
- The installation learns of errors through `src/lib/error-reporting.ts` alone (`docs/specification.md` 4.4): uncaught
  errors and rejections get there by themselves, an error boundary passes on what it caught with `reportClientError`.
  `src/lib/error-reports.ts` decides what leaves the page: name, places in the build and the route's pattern, never a
  message, an address, an ID or a value. A new field needs its form in the API description and in
  `apps/server/internal/clienterrors`, and a unit test with errors that carry content.
- Every view sets the window title: `ContentPage` and `CenteredPage` do this through `usePageTitle`; it is built only in
  `src/lib/title.ts` (view, Space, app).
- A missing connection is visible, one that is up is not: without a connection, the UI shows a notice
  (`ConnectionBanner`, which also announces it), the composer stays usable, and sending is completed after reconnecting
  or marked as failed. Browser tests read the state from `data-status` of `connection-status`, the notice's live region.
- What concerns the whole app and stands above the content (`ConnectionBanner`, `NotificationPrompt`, `CallDock`) is
  drawn by `Bar` (`src/components/layout/`): it holds surface, border, corners and distances, and the caller passes
  icon, tone, text and buttons.
- Menus and selection panels use the popover components; modal layers use Dialog, AlertDialog or Sheet. No native
  `window.alert`, `window.confirm`, `window.prompt`; confirmation prompts go through `alert(...)` from
  `src/lib/alertdialog.ts`, or `alertWithChoice(...)` where a checkbox decides on something that goes along.
- Every modal layer is on the layer stack in `src/lib/layers.ts`: Dialog, AlertDialog and Sheet register themselves
  through `useLayer`; a layer built differently does so too. While one is open, `useLayerHistory` keeps an entry of its
  own in the browser's history (same address, `layer` in the state), so that the back button and the back gesture close
  the topmost layer instead of leaving the view. A layer leaves the stack only through its own `useLayer` cleanup, once
  it has really closed. The step back that takes the entry of a closed layer away goes only through `stepBack` in
  `src/lib/step-back.ts`: the browser carries it out later, and `router.navigate`, through which every link and every
  `useNavigate` goes, waits for it (`main.tsx`). A caller does nothing for that; a view that must not show for a moment
  what a navigation leaves behind asks `heldNavigations` next to the router's state, as `SpaceLayout` does. The open
  thread is a search param (`?thread=`): opening it from the conversation adds an entry, closing it goes back to it.
  `useUnsavedGuard` does not ask on a step within the same address.
- Read state is reported only for a history that is actually visible: `useHistoryVisible` in
  `src/components/message/use-history-visible.ts` is the one place that decides it (window visible and in the
  foreground, no layer open, not covered by a thread in the narrow layout through `CoveredContext`). A view that reports
  read state asks it, not `document.visibilityState`.
- The narrow layout (below `md`, `useWideLayout`) changes the arrangement, not the tree: the conversation stays mounted
  under an open thread (`inert`, `data-covered`), and crossing the breakpoint keeps position, draft and edit. Below
  `md`, the Space rail and the sidebar are one drawer (`NavigationDrawer`, overlay `navigation`), opened by
  `DrawerButton` in a view's header or `NavigationBar` above a page without one (also `ErrorView` and `PendingView`).
  The button carries what waits in the Spaces (`useWaiting`); the rail and the button count by the same rule
  (`spaceCounts`, `waitingAcross` in `src/lib/conversations.ts`). A dialog opened from the rail lives in the shell
  (`AppOverlays`, overlay `create-space`): turning the phone moves the rail between the window and the drawer, not the
  dialog.
- A button that offers more when it is held takes `useHold` (`src/lib/use-hold.ts`): long press, right click and
  context-menu key in one, without the click that follows. It always comes with a keyboard shortcut and a description
  that says so.
- A member's status of their own (`customStatus`, `docs/specification.md` 3.13) is shown through `useCustomStatus`
  (`src/components/members/`) and nowhere else: it takes the status away at its end, by the clock of the device. Next to
  a name stands `CustomStatusMark`, a button with a tooltip; inside a link or an option of a list, which hold no control
  of their own, `CustomStatusEmoji` with the words beside it or in the tooltip of the whole entry. The text comes from
  somebody else: it is rendered as text, never through `MessageBody`.
- The name and the picture of a person are shown through `MemberName` and `MemberPicture`
  (`src/components/members/`), which open the profile card (`docs/specification.md` 3.3); a mention in a text uses
  `ProfileTrigger`, which both build on. Inside a link, an option of a list or another button, which hold no control of
  their own, they stay text and `Avatar`. A second trigger for the same person right next to the first is `secondary`,
  which takes it out of the Tab order; `focusFirstIn` and `keepFocusIn` pass over such a button. A view that shows
  names without letting them act, such as a preview, puts `ProfileTriggersContext` with `false` around them. What a
  card may show is decided by `api`: a field that is missing is left out, never called unknown.
- A field people write in outside a dialog, for a place in a conversation, registers with `openComposer`
  (`src/lib/open-composers.ts`), and the view around it names that place with `ComposerPlaceContext`: "Mention" on a
  profile card finds its composer that way.
- `Tooltip` (`src/components/ui/tooltip.tsx`) is for what a control says beyond what it shows. It opens on hover and with
  keyboard focus, and its caller opens it on a tap; what it says is in the control's name as well. For a word that names
  an icon, `title` is enough.
- Nothing depends on hover. On a touch screen, whatever can be tapped is at least 44 px (`pointer-coarse:`, DESIGN.md),
  a message's menu opens with a long press too, and a tap on a message without replies opens its thread (`usePress`; a
  click of the mouse does not, it selects text). Browsers move a tap onto a control close to the finger: what a tap may
  mean besides that control takes clicks itself (`KEEPS_TAPS`), and `pressedElement` says where the finger is. An area
  of a message with controls of its own carries `data-own-taps`: a disabled button lets its click through to what lies
  behind it. In the narrow layout react and reply are in that menu.
  The layout fills the visual viewport (`useVisualViewport` sets `--app-top` and `--app-height` on `<html>`), so that the
  composer stays above the on-screen keyboard; the history and the thread keep their end when it opens.
- User settings live in PostgreSQL and go through the API. `localStorage` (`nacho-*`, only through `src/lib/storage.ts`)
  holds only what is tied to the device: what it knows of the drafts, which the server has as well
  (`draft:<conversationId>`, in a thread `draft:<conversationId>:<threadRootId>`), the last opened Space (`last-space`)
  and the last opened conversation (`last-conversation:<spaceId>`) and direct message (`last-direct:<spaceId>`), the ID
  for a Space's slug (`space-id:<slug>`: with it, startup knows before the first response which Space the address
  shows), column widths (`panels:<group>`, the
  sidebar's in pixels under `sidebar-width`), custom keyboard shortcuts (`hotkeys`, also as the copy of the account's)
  and whether the device keeps them with the account (`hotkeys-sync`), whether the bar about notifications has been dismissed (`notification-prompt`), the
  colors applied last (`theme`), which the script in `index.html` applies before the first paint, and the statuses of
  one's own set last in a Space (`recent-statuses:<spaceId>`). These keys are separated per account
  (`nacho-<accountId>-…`). Next to them is `nacho-account`, once per device: the account last signed in, through
  which startup finds the others. Signing out deletes everything belonging to the account and this pointer
  (`clearAccountStorage`); every new key belongs in `AccountKey` and in this list. `sessionStorage`, also through
  `storage.ts` only, holds what belongs to one tab: three brakes against loops, and what was chosen on the page that
  connects an application, for when `api` leads back to it (`connect-choice`), and the secret of the link of a sign-in
  through a provider, while the person signs in at another provider to confirm it (`identity-link`); both go with the
  tab, or when the person signs out there. Outside of this, only the service worker
  remembers anything: which notifications the device knows and which account they belong to (IndexedDB
  `nacho-notifications`). Signing out deletes that too, closes open notifications and unsubscribes the browser from its
  push service (`forgetSession`); if the page tells the worker a different account, the worker deletes it itself.
- A draft belongs to the server and to the device: `src/lib/draft-sync.ts` holds the rules (when it is saved, which
  change wins, when a composer is not overwritten) as pure logic, `src/lib/queries/draft-store.ts` connects it to the
  cache, the storage and the API. Components reach it through `useDraft` (composer) and
  `src/components/drafts/use-draft-sync.ts`; nobody else reads or writes `draft:` keys or the draft routes. What is sent
  from a composer goes through the conversation's send queue (`sendScope`), because the server deletes the draft with the
  message: a save after it would bring the text back.
- Forms validate input before submitting and show field errors from `ApiError.fields` at the affected field. In all
  forms, field errors appear only after the first submit; after that they follow the input. While saving, repeated
  submits and competing actions are blocked.
- Client-side checks are never stricter than the server: for icon and email address, `src/lib/validation.ts` follows
  `apps/server/internal/validate` rule by rule, and `trimSpace` removes leading and trailing whitespace as it does
  there. Lengths count in characters (code points), as there, not in the units of `length`; an input field therefore
  limits to twice that. The client lets through characters the browser does not know yet (`\p{Cn}`).
- Code comments only for complex logic that is not clear from the code alone, and then short (one line, the why instead
  of the what). `ponytail:` markers are exempt.
- Keyboard operation, visible focus, `label` for form fields and ARIA live regions for status messages are mandatory.
  New messages are announced to screen readers without moving focus. Color alone carries no information. Escape always
  closes the topmost layer. A dialog returns focus on close to the element it came from, even if a state or a menu item
  opened it (`src/lib/focus.ts`).

## Design system

The style reference with all tokens, roles and rules is in `DESIGN.md` next to this file.

- Typography only through the roles defined there; no `text-xs`, `text-sm`, `text-[13px]` and no arbitrary values for
  `leading`, `tracking`, `font`, `rounded` or `shadow`.
- Spacing only from the scale defined there.
- Colors only through semantic tokens, no `#hex`, `rgb()` or `hsl()` values. The theme is set on `html[data-theme]`; no
  custom fixed light/dark colors, no `next-themes`.
- Colors of one's own (`docs/specification.md` 3.16) become tokens only through `deriveTheme` in `src/lib/theme.ts`,
  and only `useAppearance` puts them on `<html>`, through the CSSOM with `applyTheme` (`src/lib/appearance.ts`); the
  script in `index.html` does the same before the first paint and changes with it. Raw colors outside `globals.css` are
  the presets in `src/constants/themes.ts` and what a person picks, shown as it is (`ColorSwatch`, the color fields).
- The Space rail, the sidebar and the drawer carry `nav-scope`, as does whatever else lies on the shell: inside, the
  ordinary tokens take the navigation's colors (DESIGN.md). A component there uses the ordinary tokens; the current entry carries `nav-current`.
- `npm run lint` checks this with `scripts/check-design.mjs`; exceptions only as `ALLOW` in the script.

## Verification

- New interaction steps get a step in the browser test. The test checks flows between people (sending, typing indicator,
  read state, mentions) with two signed-in browser contexts.
- Flows on a phone are in `tests/e2e/phone.spec.ts`, which runs only in the phone projects (Pixel with Chromium, iPhone
  with WebKit, portrait); the desktop project skips it.
- Every spec imports `test` and `expect` from `../../tests/e2e/support/fixtures.ts`. The guard there fails a test if the
  page reports a CSP violation, a console error or an unhandled exception; the test allows expected errors explicitly
  (`guard.allowStatus`, `guard.allowSignedOut`, `guard.allowConsole`). A CSP violation cannot be allowed.
- An expectation that something is absent (`toHaveCount(0)`) comes only after one that shows the view is ready: the row,
  the message, the state next to which the missing thing would be. Otherwise it also passes on a page that is still
  loading.
- If a test sets the clock (`page.clock`), it jumps with `fastForward` and waits for the response; under `runFor`, every
  call's time limit expires before its response arrives.
- The browser test accesses elements only through `data-testid`, roles, ARIA attributes and `data-*` states, never
  through CSS classes. The pages of the identity provider of the browser tests, a Keycloak that carries no
  `data-testid`, are the only exception: only `../../tests/e2e/support/provider.ts` accesses them, through the fixed IDs
  of their forms. The steps of Nacho's own sign-in are in `../../tests/e2e/support/nacho-sign-in.ts`, which specs import
  through `support/sign-in.ts`, and `Person` and `newPerson` in `support/person.ts`.
- Run `npm run format` before committing. `npm run typecheck`, `npm run build`, `npm run test:unit`, `npm run lint` and
  `npm run api:check` must be green (`task web:check` in the repository root); CI runs them on every pull request. No
  `any`, no `@ts-ignore`.
