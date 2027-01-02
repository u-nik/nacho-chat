import { LIMITS } from "./limits.ts";

// One page of the history: as many messages as the server returns without a limit given.
export const HISTORY_PAGE_SIZE = LIMITS.pageSizeDefault;

// This many pages of a conversation's history or of a thread's replies stay loaded: loading one at an end drops the one
// at the other end, so that a tab's memory does not follow how far someone scrolls (specification 5.12).
export const HISTORY_PAGES_MAX = 20;

// Consecutive messages of the same person sit under one header as long as they follow this closely.
export const MESSAGE_GROUP_MS = 5 * 60 * 1000;

// This is how deep the tree may reach that the parser reads from a message (nested quotes, lists, emphasis); beyond
// that, the message appears as text (src/lib/markdown-syntax.ts). A list in a list is four levels: far above what
// anyone types, and far below the roughly two thousand at which rendering fails.
export const MARKDOWN_DEPTH_MAX = 100;
// A longer text is not read: it cannot go out anyway, and the composer would read it on every keystroke.
export const MARKDOWN_LENGTH_MAX = 2 * LIMITS.messageLength;
// This many texts that were read stay remembered.
export const MARKDOWN_READINGS_MAX = 200;
// Up to this many characters the page reads a text itself right away: even a deliberately crafted one takes only
// milliseconds. A worker with a time limit reads longer ones (src/lib/markdown-reader.ts).
export const MARKDOWN_SYNC_LENGTH = 1000;
// This is how long reading a text in the worker may take; whatever takes longer appears as text. Rendering then reads
// it once more, on the page. An ordinary text of the largest allowed length takes a good quarter of that, the largest
// table about half.
export const MARKDOWN_TIME_MAX_MS = 50;
// If the worker does not answer for this long, it is stuck in a text: it is terminated and started again.
export const MARKDOWN_WORKER_STALL_MS = 250;

// A table with more columns or rows, the header not counted, appears as text, and so does one that would bring all
// tables of a message above this many cells: as many as the largest table has. A row may be written with fewer cells
// than the header has, and shows them all the same (src/lib/markdown-structure.ts).
export const TABLE_COLUMNS_MAX = 20;
export const TABLE_ROWS_MAX = 100;
export const TABLE_CELLS_MAX = TABLE_COLUMNS_MAX * (TABLE_ROWS_MAX + 1);

// A code block takes its colors from a worker (src/lib/highlight-runner.ts). This is how long one may take; whatever
// takes longer stays plain, and the worker is terminated and started again.
export const HIGHLIGHT_TIME_MAX_MS = 500;
// From this many characters on, a line of code stays plain: the time some rules take grows with the square of a line's
// length and more. Up to here, crafted lines cost a few dozen milliseconds in nearly every language.
export const HIGHLIGHT_LINE_MAX = 1000;
// A longer block stays plain: every character can become an element on the page. Counted in units of `length`, not in
// characters like a message: only a block full of emoji gets above it.
export const HIGHLIGHT_LENGTH_MAX = LIMITS.messageLength;

// A longer formula appears as its source, and so do those of a message after this many or after this many characters of
// all together (src/lib/markdown.ts): what they cost whoever opens the conversation grows with their number and length.
export const FORMULA_LENGTH_MAX = 1000;
export const FORMULAS_MAX = 50;
export const FORMULAS_LENGTH_MAX = 3000;
// This is how long a worker may take for a formula (src/lib/formula-runner.ts); whatever takes longer appears as its
// source, and the worker is terminated and started again. An ordinary one takes a few milliseconds.
export const FORMULA_TIME_MAX_MS = 200;
// This long a formula waits for its font before it shows in another one.
export const FORMULA_FONT_WAIT_MS = 3000;
// This long the page keeps a formula of a field once the field no longer shows it: the message takes it over drawn. What
// is written there may go out as a self-deleting message, and nothing may keep its text (specification 3.7).
export const FORMULA_FIELD_KEPT_MS = 1000;
// This many macros a formula may use, and this large one of its rules and gaps may be, in the font size of the text.
export const FORMULA_EXPANSIONS_MAX = 500;
export const FORMULA_SIZE_MAX_EM = 5;
// A formula may become this many elements and as many characters (partsMax in src/lib/formula-tree.ts), and this deep;
// beyond that it appears as its source.
export const FORMULA_PARTS_BASE = 100;
export const FORMULA_PARTS_PER_CHARACTER = 2;
export const FORMULA_DEPTH_MAX = 100;
// A sign that grows with what it stands around counts as this many of these parts, and as more for each element around it
// (growthIn in src/lib/formula.ts).
export const FORMULA_GROWING_PARTS = 5;
// For each of these parts, WebKit may come by the elements of a formula this often (visitsIn): fractions in each other's
// numerators double that with every one more, and 25 of them take minutes.
export const FORMULA_VISITS_PER_PART = 10;

// Up to this many emoji are shown large when a message holds nothing else (src/lib/large-emoji.ts).
export const LARGE_EMOJI_MAX = 3;

// This long after focus has left it, the composer goes back to one line: longer than between the two presses of a double
// click, which would otherwise hit something else in the history above it.
export const COMPOSER_REST_MS = 300;

// A draft goes to the server this long after the last key.
export const DRAFT_SAVE_DELAY_MS = 2_000;

// For this long after the last key, a composer that has focus is not overwritten by a later change of another device.
export const DRAFT_GUARD_MS = 30_000;

// A draft whose saving failed is tried again after this pause.
export const DRAFT_RETRY_MS = 20_000;

// Signing out waits this long at the most for the drafts that are only on this device.
export const DRAFT_SIGN_OUT_MS = 5_000;

// The counter at the composer appears only when the limit comes into sight.
export const COMPOSER_COUNTER_FROM = 0.9;

// From the next value on, a counter shows only "99+".
export const UNREAD_BADGE_MAX = 99;

// This is how long the read state waits before it is reported: whoever only pages through does not trigger a call per
// message.
export const READ_STATE_DELAY_MS = 400;

// This is how long the message stays highlighted at which a permalink opens the history.
export const MESSAGE_HIGHLIGHT_MS = 3000;

// How long after its event a message still counts as just arrived (src/lib/live-messages.ts): its row renders in that
// time.
export const LIVE_MS = 1000;

// This close to the bottom end, the history counts as "at the bottom" and follows new messages.
export const HISTORY_END_THRESHOLD_PX = 48;

// For this long after wheel, finger, scroll key or grabbing the scrollbar, a movement of the history counts as the
// person's.
export const USER_SCROLL_WINDOW_MS = 500;

// Loading more starts this many rows before the edge of what is loaded, so that it rarely becomes visible while
// scrolling.
export const HISTORY_LOAD_MARGIN_ROWS = 8;

// Estimated height of a history row until it is measured.
export const HISTORY_ROW_ESTIMATE_PX = 48;

// This much of a new message's text is heard by screen readers.
export const ANNOUNCEMENT_LENGTH = 160;

// This is how long the input in the "Browse channels" search field rests before it goes into the URL and thereby
// becomes the query.
export const CHANNEL_SEARCH_DELAY_MS = 300;

// This is how long the input of a picker that asks the server (members, channels, the quick switcher, "Written by")
// rests before it becomes the query: a burst of typing is one call (specification 5.12).
export const SEARCH_SETTLE_MS = 150;

// This is how long something in a section of the sidebar is unread before its menu to mark it as read appears: while the
// person reads along, every message is unread for a moment (READ_STATE_DELAY_MS and the call).
export const SECTION_UNREAD_SETTLE_MS = 1500;

// At most this often the composer says that someone is typing; for this long the others show it if nothing follows
// (specification 5.8).
export const TYPING_SIGNAL_INTERVAL_MS = 3000;
export const TYPING_SHOWN_MS = 5000;

// Up to this many people typing, the names appear; above that it says "Several people".
export const TYPING_NAMES_MAX = 3;

// For this long after the last input someone counts as present; at most this often the tab reports that something was
// done. After a report that stated an age, the next one does not wait (signals.ts).
export const ACTIVITY_WINDOW_MS = 10 * 60 * 1000;
export const ACTIVITY_SIGNAL_INTERVAL_MS = 60 * 1000;

// The tab tells the server whose presence it shows, collected shortly after they appear and regularly again afterwards:
// that way it is noticed when a pod has disappeared that reported someone as online. The server accepts no more than
// one list per second (specification 5.8).
export const PRESENCE_WATCH_DELAY_MS = 100;
export const PRESENCE_WATCH_PACE_MS = 1000;
export const PRESENCE_WATCH_INTERVAL_MS = 60 * 1000;
// This is how long a presence that the server does not repeat stays valid: two missed responses and some slack. After
// that the tab shows none, instead of passing off an old one as current.
export const PRESENCE_STALE_MS = 2.5 * PRESENCE_WATCH_INTERVAL_MS;

// The server learns which conversation is in front shortly after the switch and at most this often: otherwise whoever
// moves through the sidebar with the keyboard sends more than the server allows one connection.
export const FOCUS_SIGNAL_DELAY_MS = 50;
export const FOCUS_SIGNAL_INTERVAL_MS = 250;

// This long the name of a member looked up by ID (a mention the message does not name, the creator at the start of a
// channel) stays valid: a row that scrolls back into view does not ask again each time.
export const MEMBER_REFERENCE_STALE_MS = 5 * 60 * 1000;

// This much of a root message's text appears in the "Threads" view.
export const THREAD_SUMMARY_LENGTH = 200;
// This many matches are shown by the emoji picker's search, this many by the composer's suggestion list.
export const EMOJI_SEARCH_RESULTS = 64;
export const EMOJI_SUGGESTIONS = 8;
// Of these, the emoji of the Space keep up to this many places (3.28).
export const SPACE_EMOJI_SUGGESTIONS = 4;
// The picker's grid has this many emoji per row, the skin tones of one emoji this many.
export const EMOJI_COLUMNS = 8;
// With a finger every emoji is a target of 44 px: fewer fit next to each other.
export const EMOJI_COLUMNS_COARSE = 6;
export const EMOJI_VARIANT_COLUMNS = 6;
// A composer suggestion list shows at most this many entries; whoever needs more keeps typing.
export const SUGGESTIONS_MAX = 8;
// Of these, the `@` list keeps this many places for groups: otherwise the members of a large Space would always fill it.
export const GROUP_SUGGESTIONS_MAX = 3;
// This many targets per group are shown by the quick switcher.
export const SWITCHER_GROUP_MAX = 6;

// Spread over this period, a Space's browsers reload what all of them hear at the same moment: that its members or one
// of its public channels have changed.
export const SPACE_RELOAD_SPREAD_MS = 1000;

// What retention removed from a conversation reloads the lists that showed some of it after half of this at the earliest
// and all of it at the latest, once for everything that arrives until then: a first run over years of messages reports
// itself several times per second, to every member.
export const EXPIRY_RELOAD_PACE_MS = 5000;

// This is how long the browser collects messages from a Space with muted conversations before it asks for that Space's
// counter once again.
export const UNREAD_RELOAD_PACE_MS = 1000;
// For this long after the server has answered with the counters, a message may arrive that the answer includes already.
// Most arrive within 300 ms (specification 4.1), later where the server is busy.
export const UNREAD_OVERLAP_MS = 2000;
// The browser asks again at most this often because of such messages, and of those that arrive during a request.
export const UNREAD_CHECK_PACE_MS = 4000;

// This is how long a page waits for the service worker to say whether it showed a notification the page handed it. The
// worker may hold it for an interval and then fetch the account and the text; a sound after that would come too late.
export const WORKER_VERDICT_MS = 30_000;

// This is how long a page waits for the service worker to take a notification at all. A worker of the previous build
// does not know the request and stays silent; a current one confirms it at once, also when it has just been started.
export const WORKER_TAKEN_MS = 3000;

// This is how long the browser's push service has to accept the subscription.
export const PUSH_SUBSCRIBE_MS = 15_000;

// This is how often the browser tries again when the server is not accepting its Web Push address right now.
export const PUSH_SIGN_UP_RETRIES = 2;

// After this long, a tab tries again to register the service worker if registering failed.
export const WORKER_RETRY_MS = 60_000;

// The app's badge counts what is unread among this many of the newest notifications, the most the API gives at once:
// the page and the service worker both (public/sw.js, BADGE_PAGE).
export const APP_BADGE_PAGE = 100;

// The app's window asks for the badge's number at most once per interval while the counters keep changing.
export const APP_BADGE_PACE_MS = 2000;

// A finger or a pen held this long asks for more: on an emoji for its skin tones, as a right click does, on a message
// for its menu, on Send, there with the mouse too, for sending later. Whoever moves the finger further than LONG_PRESS_SLOP_PX meanwhile is scrolling.
export const LONG_PRESS_MS = 500;
export const LONG_PRESS_SLOP_PX = 10;

// How long a call in a direct message rings in the open window before the toast goes; the entry and the bar stay.
export const CALL_RING_MS = 30_000;

// How many calls a tab remembers as rung, so that each rings once: a call that many rings ago has long ended.
export const CALL_RUNG_KEPT = 100;

// How many people show their screen in a call at the same time. The clients keep to it; the media server knows no limit.
export const CALL_SCREENS_MAX = 2;

// For so long after one's own screen went out, a third one is a sign that several people started at the same moment:
// the own one goes back. A screen that has run longer stays.
export const CALL_SCREEN_SETTLE_MS = 5000;

// How wide the call must be for two screens next to each other; in a narrower one, only one is large.
export const CALL_SCREENS_SIDE_BY_SIDE_PX = 720;

// What changes the activity of the person reloads it after half of this at the earliest and all of it at the latest:
// once for everything that arrives until then, and not in every browser at the same moment.
export const ACTIVITY_RELOAD_PACE_MS = 1000;
