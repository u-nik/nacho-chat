// Nacho's service worker (docs/specification.md 3.14): it shows notifications, keeps the number on the app's icon and
// opens the app. It buffers nothing and answers no fetch from the page. A push carries no payload, it only wakes the
// worker: the worker asks the API what is new, with the browser's session. An open page hands it what it hears of; the
// worker alone decides whether that is shown, so that several tabs show one notification.

const DATABASE = "nacho-notifications";
const STORE = "state";
const STATE = "state";
// How many notifications a push reads from the API: the newest, one page.
const PAGE = 20;
// At most this many of them are shown: the newest.
const BATCH = 5;
// At most this many pages of what is unread the worker reads to learn which notifications are out of date.
const UNREAD_PAGES = 5;
// How many notifications the worker remembers as known to this device.
const KNOWN = 100;
// How long an open window has to say whether it can open the message. After a click, the browser lets the worker
// open a window or bring one to the front only briefly (Firefox: one second); the deadline stays below that.
const ANSWER_MS = 500;
// How long the worker waits for an answer from the API: a push gives it only limited time.
const FETCH_MS = 5000;
// The interval between two notifications that open pages ask for: of what arrives during it, only the newest is shown
// afterwards.
const PACE_MS = 1500;
// The application's mark for the status bar of Android, which shows only its shape.
const BADGE = "/badge.png";
// Required on every writing request (apps/server/internal/api); the page sends it the same way.
const CSRF_HEADER = "X-Nacho-Csrf";
// What the app's icon counts, as on the page (APP_BADGE_PAGE in src/constants/chat.ts, BADGE_KINDS in
// src/lib/notifications.ts): the unread direct messages and mentions, at most this many.
const BADGE_PAGE = 100;
const BADGE_KINDS = ["direct", "mention"];
// The ID of a message or an account. The worker remembers only such values.
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The kind of a notification that reminds the person of a message they saved (3.31).
const REMINDER = "reminder";

function isId(value) {
  return typeof value === "string" && ID.test(value);
}

function isMoment(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

// What a notification is known by: its message. A reminder stands beside what the message itself gave, and the person
// can be reminded of the same message again: it is known by its moment as well.
function keyOf(notification) {
  return isReminder(notification)
    ? `${notification.messageId}@${Date.parse(notification.createdAt)}`
    : notification.messageId;
}

function isReminder(notification) {
  return notification.kind === REMINDER && isMoment(notification.createdAt);
}

function isKey(value) {
  if (typeof value !== "string") {
    return false;
  }
  const [id, moment, ...rest] = value.split("@");
  return isId(id) && rest.length === 0 && (moment === undefined || /^\d+$/.test(moment));
}

// Where the API has what a notification shows.
function textPath(notification) {
  const space = `/api/v1/spaces/${encodeURIComponent(notification.spaceId)}`;
  const message = encodeURIComponent(notification.messageId);
  return isReminder(notification)
    ? `${space}/saved-messages/${message}/notification`
    : `${space}/notifications/${message}`;
}

self.addEventListener("install", () => {
  // A new version replaces the old one immediately: it holds no state that a page relies on.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// What this device knows. `known`: the notifications it has shown or that an open page has reported to it, oldest
// first, by their keys (keyOf), each with the moment it was created, if known. `floor`: whatever was not created later
// than this is old and is no longer shown. `started`: a push has already read here once what there is. `account`: whom
// all of this belongs to. `badged`: the worker has put a number on the app's icon that it has not taken away yet.
// Notifications do not arise in the order of their messages; a single marker ("up to here") would therefore skip
// whatever arrives later for an older message.
function fresh() {
  return { account: null, started: false, floor: null, known: [], badged: false };
}

// Nobody has checked what is in storage: only what has the right shape is read.
function stateOf(value) {
  const given = value !== null && typeof value === "object" ? value : {};
  const known = [];
  for (const entry of Array.isArray(given.known) ? given.known : []) {
    if (entry !== null && typeof entry === "object" && isKey(entry.id)) {
      known.push({ id: entry.id, at: isMoment(entry.at) ? entry.at : null });
    }
  }
  return {
    account: isId(given.account) ? given.account : null,
    started: given.started === true,
    floor: isMoment(given.floor) ? given.floor : null,
    known: known.slice(-KNOWN),
    badged: given.badged === true,
  };
}

function isAfter(moment, floor) {
  return floor === null || Date.parse(moment) > Date.parse(floor);
}

// Remembers what the device now knows about. Whatever drops out of the set for this is old: the floor moves up to it
// so that it does not come back as new.
function remember(state, entries) {
  for (const entry of entries) {
    const found = state.known.find((known) => known.id === entry.id);
    if (found === undefined) {
      state.known.push({ id: entry.id, at: entry.at });
    } else if (found.at === null) {
      found.at = entry.at;
    }
  }
  while (state.known.length > KNOWN) {
    const dropped = state.known.shift();
    if (dropped.at !== null && isAfter(dropped.at, state.floor)) {
      state.floor = dropped.at;
    }
  }
}

function openState() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Without storage, the device knows nothing: every push is then its first.
async function readState() {
  try {
    const database = await openState();
    try {
      return await new Promise((resolve, reject) => {
        const request = database.transaction(STORE).objectStore(STORE).get(STATE);
        request.onsuccess = () => resolve(stateOf(request.result));
        request.onerror = () => reject(request.error);
      });
    } finally {
      database.close();
    }
  } catch {
    return fresh();
  }
}

// Changes the state in one transaction: read, changed, written. `change` returns what applies afterwards; null
// deletes it. false if the storage failed.
async function changeState(change) {
  try {
    const database = await openState();
    try {
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(STORE, "readwrite");
        const store = transaction.objectStore(STORE);
        const request = store.get(STATE);
        request.onsuccess = () => {
          const next = change(stateOf(request.result));
          if (next === null) {
            store.delete(STATE);
          } else {
            store.put(next, STATE);
          }
        };
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      database.close();
    }
    return true;
  } catch {
    // Without storage, there is nothing to remember.
    return false;
  }
}

// What open pages asked about while the storage failed: otherwise a second tab would have the same shown again.
const unstored = [];

// Remembers that an open page has heard of the notification with this key. true if the device did not know it yet: only
// then is anything shown for it.
async function note(key) {
  let fresh = false;
  const stored = await changeState((state) => {
    fresh = !state.known.some((entry) => entry.id === key);
    remember(state, [{ id: key, at: null }]);
    return state;
  });
  if (!stored) {
    fresh = !unstored.includes(key);
    if (fresh) {
      unstored.push(key);
      unstored.splice(0, unstored.length - KNOWN);
    }
  }
  return fresh;
}

// The worker does one thing after another: otherwise two pushes in quick succession would read the same state and
// show the same thing, and a sign-out would overtake the push that is still showing.
let turn = Promise.resolve();

function inTurn(run) {
  const done = turn.then(run);
  turn = done.catch(() => {});
  return done;
}

async function closeAll() {
  for (const notification of await self.registration.getNotifications()) {
    notification.close();
  }
}

// Which of these notifications, by their keys, the API no longer lists. What lies beyond the pages the worker reads may
// still stand.
async function goneOf(keys) {
  const unlisted = new Set(keys);
  let cursor = null;
  for (let page = 0; page < UNREAD_PAGES; page += 1) {
    const from = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
    const list = await getJSON(`/api/v1/notifications?limit=${BADGE_PAGE}${from}`);
    if (!isList(list)) {
      return new Set();
    }
    for (const ref of list.items.filter(isRef)) {
      unlisted.delete(keyOf(ref));
    }
    if (typeof list.nextCursor !== "string") {
      return unlisted;
    }
    cursor = list.nextCursor;
  }
  return new Set();
}

// The person has marked conversations as read, on this or another device: the notifications of what is read close, and so
// do reminders they have dealt with. If the worker cannot learn what still stands, all stay.
async function closeRead() {
  const shown = (await self.registration.getNotifications()).filter((notification) => isKey(notification.tag));
  if (shown.length === 0) {
    return;
  }
  let gone;
  try {
    gone = await goneOf(shown.map((notification) => notification.tag));
  } catch {
    return;
  }
  for (const notification of shown) {
    if (gone.has(notification.tag)) {
      notification.close();
    }
  }
}

// The number on the app's icon (Badging API): the unread direct messages and mentions across all Spaces. Every
// message counts once, as on the page (badgeCount in src/lib/notifications.ts).
function badgeCount(items) {
  return items.filter((item) => item !== null && typeof item === "object" && BADGE_KINDS.includes(item.kind)).length;
}

function isList(value) {
  return value !== null && typeof value === "object" && Array.isArray(value.items);
}

// Nothing depends on the badge: where the browser lacks it or refuses it (iOS without the permission for
// notifications), the icon stays as it is. Returns whether the icon now shows the count.
async function setBadge(count) {
  if (typeof self.navigator.setAppBadge !== "function") {
    return false;
  }
  try {
    await (count > 0 ? self.navigator.setAppBadge(count) : self.navigator.clearAppBadge());
    return true;
  } catch {
    // The app's counters show the same.
    return false;
  }
}

// After a push, the icon shows what is unread now. The worker asks once it has shown everything: the list the push
// read is seconds old by then, and the app may have been opened and read in the meantime. If it cannot learn it, the
// icon keeps its number.
async function updateBadge() {
  if (typeof self.navigator.setAppBadge !== "function") {
    return;
  }
  const kinds = BADGE_KINDS.map((kind) => `&kind=${kind}`).join("");
  let list;
  try {
    list = await getJSON(`/api/v1/notifications?limit=${BADGE_PAGE}${kinds}`);
  } catch {
    return;
  }
  const count = badgeCount(isList(list) ? list.items : []);
  if (await setBadge(count)) {
    await changeState((state) => ({ ...state, badged: count > 0 }));
  }
}

// Sign-out and another account take away the number the worker has put on the icon; the page takes away any number in
// both cases (src/lib/queries/session.ts, src/routes/_app.tsx). The worker touches the icon only for its own: in
// Chromium's headless shell, on which the browser tests run, the call from a worker ends the page's process.
async function unbadge(badged) {
  if (badged) {
    await setBadge(0);
  }
}

// The person has signed out: whatever this device knew about their account and still shows disappears, the number
// on the icon too.
async function forget() {
  drop();
  const { badged } = await readState();
  await changeState(() => null);
  await closeAll();
  await unbadge(badged);
}

// A page says who is signed in. If it is someone other than last time (the session expired without a sign-out),
// nothing the device knows and shows belongs to this account.
async function meet(accountId) {
  let other = false;
  let badged = false;
  await changeState((state) => {
    other = state.account !== null && state.account !== accountId;
    badged = other && state.badged;
    return { ...(other ? fresh() : state), account: accountId };
  });
  if (other) {
    drop();
    await closeAll();
    await unbadge(badged);
  }
}

class Refused extends Error {
  constructor(status) {
    super(`status ${status}`);
    this.status = status;
  }
}

async function getJSON(path) {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_MS),
  });
  if (!response.ok) {
    throw new Refused(response.status);
  }
  return response.json();
}

async function putJSON(path, body) {
  const response = await fetch(path, {
    method: "PUT",
    credentials: "same-origin",
    headers: { Accept: "application/json", "Content-Type": "application/json", [CSRF_HEADER]: "1" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(FETCH_MS),
  });
  if (!response.ok) {
    throw new Refused(response.status);
  }
}

// The texts of the worker itself, in the language of the account where the worker has fetched it, otherwise in the
// browser's first language that the worker has texts for, as in the page: the API writes those of a notification.
function texts(locale) {
  const languages = locale === "de" || locale === "en" ? [locale] : (self.navigator.languages ?? []);
  const chosen = [...languages, self.navigator.language ?? ""]
    .map((language) => String(language).toLowerCase().split("-")[0])
    .find((base) => base === "de" || base === "en");
  return chosen === "de"
    ? { unknown: "Es gibt Neues für dich.", read: "Als gelesen markieren", join: "Beitreten", watch: "Ansehen" }
    : { unknown: "There is something new for you.", read: "Mark as read", join: "Join", watch: "Watch" };
}

function isSeq(value) {
  return Number.isSafeInteger(value) && value > 0;
}

// Only where the browser shows actions at all: elsewhere it would ignore them or refuse the notification.
function offersActions() {
  return typeof self.Notification === "function" && self.Notification.maxActions > 0;
}

// The notification's buttons: for the entry of a call that runs, joining it, or watching it if it began with somebody's
// screen (3.29); otherwise marking as read, except
// for a reminder, which has nothing to do with whether the message is read.
function actionsFor(notification, readable, locale) {
  if (!offersActions()) {
    return [];
  }
  if (isId(notification.callId)) {
    const { join, watch } = texts(locale);
    return [{ action: "join", title: notification.callStartedWith === "screen" ? watch : join }];
  }
  return readable ? [{ action: "read", title: texts(locale).read }] : [];
}

// The writer's picture, from the address the API gives: only one of this origin. A pod of an earlier release names
// none, nor the sequence number, nor a call. `about`: what is shown, as the list or the page named it. `locale`: the
// account's language, where the worker knows it.
function show(notification, about, locale) {
  const picture = notification.avatarUrl;
  const readable = isSeq(notification.seq) && !isReminder(about);
  const actions = actionsFor(notification, readable, locale);
  return self.registration.showNotification(notification.title, {
    body: notification.body,
    tag: keyOf(about),
    ...(typeof picture === "string" && picture.startsWith("/") && !picture.startsWith("//") ? { icon: picture } : {}),
    badge: BADGE,
    ...(actions.length > 0 ? { actions } : {}),
    data: {
      spaceId: notification.spaceId,
      conversationId: notification.conversationId,
      messageId: notification.messageId,
      url: notification.permalink,
      ...(readable
        ? { seq: notification.seq, threadRootId: isId(notification.threadRootId) ? notification.threadRootId : null }
        : {}),
      ...(isId(notification.callId) ? { callId: notification.callId } : {}),
    },
  });
}

// Where the worker cannot learn what is new (no network, session expired), it only says that there is something: a
// push without a notification costs the app the browser's trust. If it knows which message it is about and only its
// text is missing, the click opens it in an open window.
function showUnknown(about, locale) {
  return self.registration.showNotification("Nacho", {
    body: texts(locale).unknown,
    tag: about === null ? "nacho-new" : keyOf(about),
    badge: BADGE,
    data:
      about === null
        ? { url: "/" }
        : { spaceId: about.spaceId, conversationId: about.conversationId, messageId: about.messageId, url: "/" },
  });
}

function isRef(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    isId(value.messageId) &&
    isId(value.spaceId) &&
    isId(value.conversationId) &&
    isMoment(value.createdAt)
  );
}

// Whether the person is not to be disturbed (docs/specification.md 3.14): they have paused the notifications, or it is
// outside their working hours. `since`: when the last such time ended, null if none did; nothing is shown afterwards
// for what came before. The answer is as of this moment, so that the device's clock does not count. A pod of an
// earlier release names neither.
function quietTimeOf(account) {
  const given = account !== null && typeof account === "object" ? account.quietTime : null;
  const time = given !== null && typeof given === "object" ? given : {};
  return { quiet: isMoment(time.until), since: isMoment(time.endedAt) ? time.endedAt : null };
}

function later(first, second) {
  return second !== null && isAfter(second, first) ? second : first;
}

async function announce() {
  const state = await readState();
  const [account, listed] = await Promise.allSettled([
    getJSON("/api/v1/account"),
    getJSON(`/api/v1/notifications?limit=${PAGE}`),
  ]);
  const { quiet, since } = quietTimeOf(account.status === "fulfilled" ? account.value : null);
  if (quiet) {
    // The server wakes nobody who is quiet: this push was under way when the quiet time began, or waited for the
    // device. What it is about is in the counters.
    return;
  }
  if (listed.status === "rejected") {
    await showUnknown(null);
    return;
  }
  const list = listed.value;
  const floor = later(state.floor, since);
  // The API lists the newest notification first. What came during a quiet time is not caught up on.
  const refs = isList(list)
    ? list.items.filter(isRef).filter((ref) => since === null || isAfter(ref.createdAt, since))
    : [];
  if (refs.length === 0) {
    // Everything has been read in the meantime.
    return;
  }
  const more = typeof list.nextCursor === "string";
  const oldest = refs[refs.length - 1];
  const known = new Set(state.known.map((entry) => entry.id));
  const news = refs.filter((ref) => !known.has(keyOf(ref)) && isAfter(ref.createdAt, floor));
  // A device's first push shows only the newest: otherwise it would show everything unread from the last weeks at
  // once. After that, each push shows what the device does not know yet, in the order of creation.
  let picked = state.started ? news.slice(0, BATCH).reverse() : [];
  if (picked.length === 0) {
    // Nothing new: the push came after one that already showed it, or an open page knew about it. The browser wants
    // to see a notification for every push; the newest is therefore shown once more, in its old place and without a
    // new alert.
    picked = [refs[0]];
  }
  const texts = await Promise.allSettled(picked.map((ref) => getJSON(textPath(ref))));
  let failed = null;
  for (const [index, text] of texts.entries()) {
    if (text.status === "fulfilled") {
      try {
        await show(text.value, picked[index]);
      } catch {
        failed = picked[index];
      }
    } else if (!(text.reason instanceof Refused && text.reason.status === 404)) {
      // 404: the message has been deleted in the meantime, or the person is no longer a member. Everything else is a
      // fetch that failed.
      failed = picked[index];
    }
  }
  if (failed !== null) {
    // One for all whose text was missing, with the newest of them.
    await showUnknown(failed);
  }
  const entries = (found) => found.map((ref) => ({ id: keyOf(ref), at: ref.createdAt }));
  await changeState((next) => {
    if (!next.started) {
      // The device knows what the first push found; whatever no longer fit on the page is old.
      next.started = true;
      next.floor = later(more ? oldest.createdAt : null, since);
      remember(next, entries(refs.toReversed()));
      return next;
    }
    next.floor = later(next.floor, since);
    // Whatever only a page knew about so far now gets its moment.
    remember(next, entries(refs.filter((ref) => next.known.some((entry) => entry.id === keyOf(ref)))));
    remember(next, entries([...news.toReversed(), ...picked]));
    if (more && news.includes(oldest) && isAfter(oldest.createdAt, next.floor)) {
      // The new ones extend beyond the page: the device no longer shows whatever lies behind it.
      next.floor = oldest.createdAt;
    }
    return next;
  });
}

self.addEventListener("push", (event) => {
  event.waitUntil(
    inTurn(async () => {
      try {
        await announce();
      } finally {
        await updateBadge();
      }
    }),
  );
});

// What the worker answers a page that handed it a notification: whether it was shown, and whether the page plays
// the sound for it.
const QUIET = { shown: false, sound: false };
const TAKEN = { type: "taken" };

// Whether the person sits in front of a window of the application: then they see the counters, even if the window
// shows another conversation.
async function looking() {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.some((client) => client.focused && client.visibilityState === "visible");
}

// The switches of the account, at the moment of showing: another tab may have changed them, and the page that asked
// hears nothing of that. During a quiet time they are off. If the account cannot be fetched, what the page knows
// applies; without a session (401), no notification: the person has signed out, and a page that has not noticed yet
// asks in vain. `since`: when the last quiet time ended.
async function switches(request) {
  try {
    const account = await getJSON("/api/v1/account");
    const given = account !== null && typeof account === "object" ? account.notifications : null;
    if (given !== null && typeof given === "object" && typeof given.browser === "boolean") {
      const { quiet, since } = quietTimeOf(account);
      if (quiet) {
        return { browser: false, sound: false };
      }
      // A pod of an earlier release does not name the sound: then it is off.
      return { browser: given.browser, sound: given.sound === true, locale: account.locale, since };
    }
  } catch (error) {
    if (error instanceof Refused && error.status === 401) {
      return { browser: false, sound: false };
    }
  }
  return { browser: request.browser, sound: request.sound, since: null };
}

// Shows what a page heard of, unless the person is looking, is not to be disturbed right now or was not when it came, or
// has switched notifications off in the profile. The page in the desktop app, which has no worker, follows the same
// rules (src/lib/notifications.ts, desktopSwitches and desktopNoticeText).
async function decide(request) {
  if (await looking()) {
    return QUIET;
  }
  const wanted = await switches(request);
  if (!wanted.browser) {
    return QUIET;
  }
  let text = null;
  try {
    text = await getJSON(textPath(request));
  } catch (error) {
    if (error instanceof Refused && (error.status === 404 || error.status === 401)) {
      // The message has been deleted in the meantime, the person no longer belongs to the conversation or has dealt with
      // the reminder; or the session has ended since the switches were read.
      return QUIET;
    }
  }
  if (text !== null && wanted.since !== null && isMoment(text.createdAt) && !isAfter(text.createdAt, wanted.since)) {
    // It came during the quiet time that has just ended.
    return QUIET;
  }
  // Whoever has come to a window in the meantime sees it there.
  if (await looking()) {
    return QUIET;
  }
  try {
    await (text === null ? showUnknown(request, wanted.locale) : show(text, request, wanted.locale));
  } catch {
    // The browser does not show it: the app's counters keep showing the message.
    return QUIET;
  }
  return { shown: true, sound: wanted.sound };
}

// The pace at which pages have something shown: at most one notification per interval, and of what arrives during
// it, only the newest, after it; the counters show the rest. It lives in memory: a worker that the browser starts anew
// starts without a pause. `held`: what waits for the end of the interval, with the answer that its page still waits
// for. The end of the interval takes its turn like everything else: a request or a sign-out that came before it is
// dealt with first.
let pausing = false;
let held = null;

async function present(request, settle) {
  let verdict = QUIET;
  try {
    verdict = await decide(request);
  } catch {
    // Nothing was shown.
  } finally {
    settle(verdict);
    if (verdict.shown) {
      pausing = true;
      setTimeout(() => inTurn(resume), PACE_MS);
    }
  }
}

async function resume() {
  pausing = false;
  const next = held;
  held = null;
  if (next !== null) {
    await present(next.request, next.settle);
  }
}

// After a sign-out or with someone else, nothing that waits is shown any more.
function drop() {
  held?.settle(QUIET);
  held = null;
  unstored.length = 0;
}

// A page heard of a notification and asks the worker to show it. The first page to ask about it decides; a second
// one finds it known and has nothing shown. The answer goes back on the page's channel.
function hear(request, port) {
  return new Promise((resolve) => {
    const settle = (verdict) => {
      port?.postMessage(verdict);
      resolve();
    };
    inTurn(async () => {
      if (!(await note(keyOf(request)))) {
        settle(QUIET);
        return;
      }
      if (pausing) {
        held?.settle(QUIET);
        held = { request, settle };
        return;
      }
      await present(request, settle);
    });
  });
}

// Nobody has checked what a page sends: only a request with the IDs it needs is read. `browser` and `sound`: what the
// page knows of the switches in the profile; off while it knows of a quiet time. A page of the previous build names no
// kind and hands over no reminder.
function heardOf(data) {
  if (!isId(data.spaceId) || !isId(data.conversationId) || !isId(data.messageId)) {
    return null;
  }
  return {
    kind: data.kind,
    createdAt: data.createdAt,
    spaceId: data.spaceId,
    conversationId: data.conversationId,
    messageId: data.messageId,
    browser: data.browser === true,
    sound: data.sound === true,
  };
}

// An open page hears every notification over its connection and hands it to the worker (`heard`), or only reports it
// where the browser shows none (`seen`): a later push does not show it as new. It also says who is signed in, when
// what is shown may have been read (`read`) and when the person signs out.
self.addEventListener("message", (event) => {
  const data = event.data;
  if (data === null || typeof data !== "object") {
    return;
  }
  if (data.type === "heard") {
    const request = heardOf(data);
    const port = event.ports?.[0] ?? null;
    // At once, before the verdict: a page that hears nothing takes the worker for one of the previous build.
    port?.postMessage(TAKEN);
    if (request === null) {
      port?.postMessage(QUIET);
      return;
    }
    event.waitUntil(hear(request, port));
  } else if (data.type === "seen" && isId(data.messageId)) {
    event.waitUntil(
      inTurn(() =>
        changeState((state) => {
          remember(state, [{ id: keyOf(data), at: null }]);
          return state;
        }),
      ),
    );
  } else if (data.type === "account" && isId(data.accountId)) {
    event.waitUntil(inTurn(() => meet(data.accountId)));
  } else if (data.type === "read") {
    event.waitUntil(inTurn(closeRead));
  } else if (data.type === "forget") {
    event.waitUntil(inTurn(forget));
  }
});

// Asks a window whether it can open the message. A page of the app says yes or no at once; one that does not answer
// (not signed in, still loading) counts as no after the deadline. Whoever says yes waits on the channel that the
// answer returns here for the word to do it.
function ask(client, request) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), ANSWER_MS);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data !== null && typeof event.data === "object" && event.data.able === true ? channel.port1 : null);
    };
    client.postMessage(request, [channel.port2]);
  });
}

// `join`: the person chose "Join" on the notification of a call; the window that opens its entry joins it too.
async function open(data, join = false) {
  const given = data !== null && typeof data === "object" ? data : {};
  const url = typeof given.url === "string" ? given.url : "/";
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  // The window someone is sitting in front of comes first.
  const ordered = [...windows.filter((client) => client.focused), ...windows.filter((client) => !client.focused)];
  if (typeof given.messageId !== "string") {
    // Without a message (showUnknown) there is nothing to open: a window only comes to the front.
    if (ordered.length > 0) {
      await ordered[0].focus();
      return;
    }
    await self.clients.openWindow(url);
    return;
  }
  const request = {
    type: "open",
    spaceId: given.spaceId,
    conversationId: given.conversationId,
    messageId: given.messageId,
    ...(join && isId(given.callId) ? { callId: given.callId } : {}),
  };
  // All are asked at once: a window that does not answer does not hold up the others. The first one that can is asked
  // to do it.
  const answers = ordered.map((client) => ask(client, request));
  for (const [index, answer] of answers.entries()) {
    const port = await answer;
    if (port !== null) {
      port.postMessage({ type: "go" });
      await ordered[index].focus();
      return;
    }
  }
  await self.clients.openWindow(url);
}

// "Mark as read": the read state of the conversation, for a reply that of its thread, goes up to the message. Whoever
// has read further already keeps that: the worker writes nothing then. The route sets what it is given, so a read on
// another device between the two calls can still be lost; the window is one round trip. Then the notification closes;
// if a call fails, it stays, without a word.
async function markRead(notification) {
  const given = notification.data !== null && typeof notification.data === "object" ? notification.data : {};
  if (!isId(given.spaceId) || !isId(given.conversationId) || !isSeq(given.seq)) {
    return;
  }
  const conversation = `/api/v1/spaces/${encodeURIComponent(given.spaceId)}/conversations/${encodeURIComponent(given.conversationId)}`;
  const thread = isId(given.threadRootId)
    ? `${conversation}/messages/${encodeURIComponent(given.threadRootId)}/thread`
    : null;
  try {
    const current = await getJSON(thread ?? conversation);
    const read = thread === null ? current?.membership?.lastReadSeq : current?.lastReadSeq;
    if (typeof read !== "number") {
      // Whoever does not belong to the conversation has no read state.
      return;
    }
    if (read < given.seq) {
      await putJSON(`${thread ?? conversation}/read-state`, { lastReadSeq: given.seq });
    }
    notification.close();
  } catch {
    // The notification stays: the message can still be opened from it.
  }
}

self.addEventListener("notificationclick", (event) => {
  if (event.action === "read") {
    event.waitUntil(markRead(event.notification));
    return;
  }
  event.notification.close();
  event.waitUntil(open(event.notification.data, event.action === "join"));
});
