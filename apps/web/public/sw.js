// Nacho's service worker (docs/specification.md 3.14): it shows notifications and opens the app. It buffers nothing
// and answers no fetch from the page. A push carries no payload, it only wakes the worker: the worker asks the API
// what is new, with the browser's session.

const DATABASE = "nacho-notifications";
const STORE = "state";
const STATE = "state";
// How many notifications a push reads from the API: the newest, one page.
const PAGE = 20;
// At most this many of them are shown: the newest.
const BATCH = 5;
// How many notifications the worker remembers as known to this device.
const KNOWN = 100;
// How long an open window has to say whether it can open the message. After a click, the browser lets the worker
// open a window or bring one to the front only briefly (Firefox: one second); the deadline stays below that.
const ANSWER_MS = 500;
// How long the worker waits for an answer from the API: a push gives it only limited time.
const FETCH_MS = 5000;
// The ID of a message or an account. The worker remembers only such values.
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isId(value) {
  return typeof value === "string" && ID.test(value);
}

function isMoment(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

self.addEventListener("install", () => {
  // A new version replaces the old one immediately: it holds no state that a page relies on.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// What this device knows. `known`: the notifications it has shown or that an open page has reported to it, oldest
// first, each with the moment it was created, if known. `floor`: whatever was not created later than this is old and
// is no longer shown. `started`: a push has already read here once what there is. `account`: whom all of this belongs
// to. Notifications do not arise in the order of their messages; a single marker ("up to here") would therefore skip
// whatever arrives later for an older message.
function fresh() {
  return { account: null, started: false, floor: null, known: [] };
}

// Nobody has checked what is in storage: only what has the right shape is read.
function stateOf(value) {
  const given = value !== null && typeof value === "object" ? value : {};
  const known = [];
  for (const entry of Array.isArray(given.known) ? given.known : []) {
    if (entry !== null && typeof entry === "object" && isId(entry.id)) {
      known.push({ id: entry.id, at: isMoment(entry.at) ? entry.at : null });
    }
  }
  return {
    account: isId(given.account) ? given.account : null,
    started: given.started === true,
    floor: isMoment(given.floor) ? given.floor : null,
    known: known.slice(-KNOWN),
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
// deletes it.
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
  } catch {
    // Without storage, there is nothing to remember.
  }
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

// The person has signed out: whatever this device knew about their account and still shows disappears.
async function forget() {
  await changeState(() => null);
  await closeAll();
}

// A page says who is signed in. If it is someone other than last time (the session expired without a sign-out),
// nothing the device knows and shows belongs to this account.
async function meet(accountId) {
  let other = false;
  await changeState((state) => {
    other = state.account !== null && state.account !== accountId;
    return { ...(other ? fresh() : state), account: accountId };
  });
  if (other) {
    await closeAll();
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

// The page gives a notification it shows itself the same shape (src/lib/notifications.ts): the click reads `data`.
function show(notification) {
  return self.registration.showNotification(notification.title, {
    body: notification.body,
    tag: notification.messageId,
    data: {
      spaceId: notification.spaceId,
      conversationId: notification.conversationId,
      messageId: notification.messageId,
      url: notification.permalink,
    },
  });
}

// Where the worker cannot learn what is new (no network, session expired), it only says that there is something: a
// push without a notification costs the app the browser's trust. If it knows which message it is about and only its
// text is missing, the click opens it in an open window.
function showUnknown(about) {
  const german = (self.navigator.language || "").toLowerCase().startsWith("de");
  return self.registration.showNotification("Nacho", {
    body: german ? "Es gibt Neues für dich." : "There is something new for you.",
    tag: about === null ? "nacho-new" : about.messageId,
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

async function announce() {
  const state = await readState();
  let list;
  try {
    list = await getJSON(`/api/v1/notifications?limit=${PAGE}`);
  } catch {
    await showUnknown(null);
    return;
  }
  // The API lists the newest notification first.
  const refs = list !== null && typeof list === "object" && Array.isArray(list.items) ? list.items.filter(isRef) : [];
  if (refs.length === 0) {
    // Everything has been read in the meantime.
    return;
  }
  const more = typeof list.nextCursor === "string";
  const oldest = refs[refs.length - 1];
  const known = new Set(state.known.map((entry) => entry.id));
  const news = refs.filter((ref) => !known.has(ref.messageId) && isAfter(ref.createdAt, state.floor));
  // A device's first push shows only the newest: otherwise it would show everything unread from the last weeks at
  // once. After that, each push shows what the device does not know yet, in the order of creation.
  let picked = state.started ? news.slice(0, BATCH).reverse() : [];
  if (picked.length === 0) {
    // Nothing new: the push came after one that already showed it, or an open page knew about it. The browser wants
    // to see a notification for every push; the newest is therefore shown once more, in its old place and without a
    // new alert.
    picked = [refs[0]];
  }
  const texts = await Promise.allSettled(
    picked.map((ref) =>
      getJSON(`/api/v1/spaces/${encodeURIComponent(ref.spaceId)}/notifications/${encodeURIComponent(ref.messageId)}`),
    ),
  );
  let failed = null;
  for (const [index, text] of texts.entries()) {
    if (text.status === "fulfilled") {
      try {
        await show(text.value);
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
  const entries = (found) => found.map((ref) => ({ id: ref.messageId, at: ref.createdAt }));
  await changeState((next) => {
    if (!next.started) {
      // The device knows what the first push found; whatever no longer fit on the page is old.
      next.started = true;
      next.floor = more ? oldest.createdAt : null;
      remember(next, entries(refs.toReversed()));
      return next;
    }
    // Whatever only a page knew about so far now gets its moment.
    remember(next, entries(refs.filter((ref) => next.known.some((entry) => entry.id === ref.messageId))));
    remember(next, entries([...news.toReversed(), ...picked]));
    if (more && news.includes(oldest) && isAfter(oldest.createdAt, next.floor)) {
      // The new ones extend beyond the page: the device no longer shows whatever lies behind it.
      next.floor = oldest.createdAt;
    }
    return next;
  });
}

self.addEventListener("push", (event) => {
  event.waitUntil(inTurn(announce));
});

// An open page hears every notification over its connection and reports it: a later push does not show it as new.
// It also says who is signed in and when the person signs out.
self.addEventListener("message", (event) => {
  const data = event.data;
  if (data === null || typeof data !== "object") {
    return;
  }
  if (data.type === "seen" && isId(data.messageId)) {
    event.waitUntil(
      inTurn(() =>
        changeState((state) => {
          remember(state, [{ id: data.messageId, at: null }]);
          return state;
        }),
      ),
    );
  } else if (data.type === "account" && isId(data.accountId)) {
    event.waitUntil(inTurn(() => meet(data.accountId)));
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

async function open(data) {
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

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data));
});
