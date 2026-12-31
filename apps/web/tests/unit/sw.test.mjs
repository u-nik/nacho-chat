import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { APP_BADGE_PAGE } from "../../src/constants/chat.ts";
import { BADGE_KINDS, badgeCount } from "../../src/lib/notifications.ts";

// The service worker is not a module and does not live in src/lib: it runs here in its own context, with stand-ins
// for everything the browser gives it.
const SOURCE = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");

const tick = () => new Promise((resolve) => setImmediate(resolve));

// What was created in the worker's context has its prototypes: the copy is compared.
const plain = (value) => JSON.parse(JSON.stringify(value));

function storage(state, broken) {
  const database = {
    createObjectStore() {},
    close() {},
    transaction() {
      const transaction = {
        objectStore: () => ({
          get(key) {
            const request = {};
            queueMicrotask(() => {
              request.result = state.get(key);
              request.onsuccess?.();
            });
            return request;
          },
          put(value, key) {
            state.set(key, value);
          },
          delete(key) {
            state.delete(key);
          },
        }),
      };
      setImmediate(() => transaction.oncomplete?.());
      return transaction;
    },
  };
  return {
    open() {
      const request = {};
      queueMicrotask(() => {
        if (broken) {
          request.error = new Error("no storage");
          request.onerror?.();
          return;
        }
        request.result = database;
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
}

// Message IDs in the order the messages were written: n(1) before n(2).
const n = (index) => `00000000-0000-7000-8000-${String(index).padStart(12, "0")}`;
const SPACE = "00000000-0000-7000-8000-0000000000a1";
const OTHER_SPACE = "00000000-0000-7000-8000-0000000000a2";
const CONVERSATION = "00000000-0000-7000-8000-0000000000c1";
const ADA = "00000000-0000-7000-8000-0000000000ad";
const BOB = "00000000-0000-7000-8000-0000000000b0";
const LIST = "/api/v1/notifications?limit=20";
const ACCOUNT = "/api/v1/account";
// What the app's icon counts, as the page asks for it (notificationQueries.badge).
const BADGE = `/api/v1/notifications?limit=${APP_BADGE_PAGE}${BADGE_KINDS.map((kind) => `&kind=${kind}`).join("")}`;
// The moment a notification was created: at(1) before at(2).
const at = (second) => new Date(Date.UTC(2030, 2, 5, 12, 0, 0) + second * 1000).toISOString();

// A notification for message n(index), created at(second): by default in message order.
function note(index, second = index) {
  const id = n(index);
  return {
    spaceId: SPACE,
    conversationId: CONVERSATION,
    messageId: id,
    kind: "message",
    title: `Ada in #general (${index})`,
    body: `Text ${index}`,
    permalink: `https://app.example/s/space/c/c1/m/${id}`,
    createdAt: at(second),
  };
}

// What a device knows that has already read a push.
function knowing(indexes, overrides = {}) {
  return {
    account: null,
    started: true,
    floor: null,
    known: indexes.map((index) => ({ id: n(index), at: at(index) })),
    badged: false,
    ...overrides,
  };
}

// A worker's world: `routes` names per path what the API answers (a status or a body), a write as "PUT <path>";
// anything missing fails like a fetch without network. `maxActions`: how many actions the browser shows on a
// notification; without it, the browser knows none. `badge`: the browser has the Badging API ("refuses": it rejects
// every call); `made.badges` records what the icon shows, 0 for cleared.
function world({
  state = null,
  routes = {},
  windows = [],
  language = "de-DE",
  languages = undefined,
  broken = false,
  maxActions = undefined,
  badge = false,
} = {}) {
  const stored = new Map(state === null ? [] : [["state", state]]);
  const listeners = {};
  const made = {
    fetched: [],
    written: [],
    shown: [],
    opened: [],
    timers: [],
    frames: [],
    claimed: 0,
    skipped: 0,
    closed: [],
    badges: [],
  };
  const badging = {
    setAppBadge: async (count) => {
      if (badge === "refuses") {
        throw new DOMException("The user has not granted permission.", "NotAllowedError");
      }
      made.badges.push(count);
    },
    clearAppBadge: async () => {
      if (badge === "refuses") {
        throw new DOMException("The user has not granted permission.", "NotAllowedError");
      }
      made.badges.push(0);
    },
  };
  const self = {
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
    skipWaiting: () => {
      made.skipped += 1;
    },
    navigator: {
      language,
      ...(languages === undefined ? {} : { languages }),
      ...(badge === false ? {} : badging),
    },
    ...(maxActions === undefined ? {} : { Notification: Object.assign(() => {}, { maxActions }) }),
    registration: {
      showNotification: async (title, options) => {
        made.shown.push(plain({ title, ...options }));
      },
      // What is still on screen: everything shown and not closed.
      getNotifications: async () =>
        made.shown
          .filter((shown) => !made.closed.includes(shown.tag))
          .map((shown) => ({ tag: shown.tag, data: shown.data, close: () => made.closed.push(shown.tag) })),
    },
    clients: {
      claim: async () => {
        made.claimed += 1;
      },
      matchAll: async () => windows,
      openWindow: async (url) => {
        made.opened.push(url);
      },
    },
  };
  const context = vm.createContext({
    self,
    indexedDB: storage(stored, broken),
    fetch: async (path, options) => {
      const method = options.method ?? "GET";
      const route = method === "GET" ? path : `${method} ${path}`;
      made.fetched.push(route);
      if (method !== "GET") {
        made.written.push(plain({ route, headers: options.headers, body: JSON.parse(options.body) }));
      }
      assert.equal(options.credentials, "same-origin");
      assert.equal(options.signal.ms, 5000, "every fetch has a timeout");
      const answer = routes[route];
      if (answer === undefined) {
        throw new TypeError("network");
      }
      return typeof answer === "number"
        ? { ok: false, status: answer }
        : { ok: true, status: 200, json: async () => answer };
    },
    AbortSignal: { timeout: (ms) => ({ ms }) },
    MessageChannel: class {
      constructor() {
        this.port1 = { onmessage: null, postMessage: (data) => queueMicrotask(() => this.port2.onmessage?.({ data })) };
        this.port2 = { onmessage: null, postMessage: (data) => queueMicrotask(() => this.port1.onmessage?.({ data })) };
      }
    },
    setTimeout: (run, ms) => {
      made.frames.push(ms);
      made.timers.push({ run, ms });
      return made.timers.length;
    },
    clearTimeout: (id) => {
      made.timers[id - 1] = null;
    },
  });
  vm.runInContext(SOURCE, context, { filename: "sw.js" });

  async function dispatch(type, fields = {}) {
    const waits = [];
    listeners[type]({ ...fields, waitUntil: (promise) => waits.push(promise) });
    await Promise.all(waits);
  }
  // A page hands over a notification it heard of; `port` receives the worker's answer.
  function hand(index, port = channel(), fields = {}) {
    const data = {
      type: "heard",
      spaceId: SPACE,
      conversationId: CONVERSATION,
      messageId: n(index),
      browser: true,
      sound: false,
      ...fields,
    };
    return { port, done: dispatch("message", { data, ports: [port] }) };
  }
  // Lets the timeout pass that the worker gives a window.
  async function elapse() {
    while (!made.timers.some((timer) => timer !== null)) {
      await tick();
    }
    for (const timer of made.timers.splice(0)) {
      timer?.run();
    }
  }
  const read = () => (stored.has("state") ? plain(stored.get("state")) : null);
  // The messages the device knows about, oldest first.
  const known = () => (read()?.known ?? []).map((entry) => entry.id);
  return { made, dispatch, hand, elapse, state: read, known };
}

// The page's end of the channel on which the worker answers.
// `answers` holds the verdicts; `taken` whether the worker confirmed the request before any of them.
function channel() {
  const port = {
    answers: [],
    taken: false,
    postMessage(data) {
      if (data?.type === "taken") {
        port.taken = port.answers.length === 0;
        return;
      }
      port.answers.push(plain(data));
    },
  };
  return port;
}

async function answered(port) {
  while (port.answers.length === 0) {
    await tick();
  }
  return port.answers;
}

function detail(index) {
  return `/api/v1/spaces/${SPACE}/notifications/${n(index)}`;
}

const tags = (worker) => worker.made.shown.map((shown) => shown.tag);

// A window as the worker sees it. `able`: the page says whether it can open the message; null: it does not answer
// (not signed in, still loading). `went` counts how often the worker then asked it to go.
function windowClient(overrides = {}) {
  const client = {
    focused: false,
    visibilityState: "visible",
    asked: [],
    focuses: 0,
    able: true,
    went: 0,
    postMessage(request, ports) {
      client.asked.push(plain(request));
      if (client.able === null) {
        return;
      }
      ports[0].onmessage = () => {
        client.went += 1;
      };
      ports[0].postMessage({ able: client.able });
    },
    focus: async () => {
      client.focuses += 1;
    },
    ...overrides,
  };
  return client;
}

function click(data) {
  const notification = {
    data,
    closed: 0,
    close() {
      notification.closed += 1;
    },
  };
  return notification;
}

test("a new version replaces the old one at once and takes over the open pages", async () => {
  const worker = world();
  await worker.dispatch("install");
  await worker.dispatch("activate");
  assert.equal(worker.made.skipped, 1);
  assert.equal(worker.made.claimed, 1);
});

test("a device's first push shows only the newest notification and remembers what it found", async () => {
  const worker = world({
    routes: { [LIST]: { items: [note(5), note(4), note(3)], nextCursor: null }, [detail(5)]: note(5) },
  });
  await worker.dispatch("push");
  assert.deepEqual(worker.made.fetched, [ACCOUNT, LIST, detail(5)]);
  assert.deepEqual(worker.made.shown, [
    {
      title: "Ada in #general (5)",
      body: "Text 5",
      tag: n(5),
      badge: "/badge.png",
      data: {
        spaceId: SPACE,
        conversationId: CONVERSATION,
        messageId: n(5),
        url: `https://app.example/s/space/c/c1/m/${n(5)}`,
      },
    },
  ]);
  assert.deepEqual(worker.state(), knowing([3, 4, 5]));

  // If there are more unread notifications than the push reads, everything beyond is old: it does not come back
  // as new later.
  const full = world({
    routes: { [LIST]: { items: [note(5), note(4), note(3)], nextCursor: "x" }, [detail(5)]: note(5) },
  });
  await full.dispatch("push");
  assert.deepEqual(full.state(), knowing([3, 4, 5], { floor: at(3) }));
});

test("after that a push shows what the device does not know yet, in order of creation", async () => {
  // The notification for the older message 2 was created last: its job ran later.
  const late = note(2, 7);
  const worker = world({
    state: knowing([5]),
    routes: {
      [LIST]: { items: [late, note(6), note(5)], nextCursor: null },
      [detail(2)]: late,
      [detail(6)]: note(6),
    },
  });
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [n(6), n(2)]);
  assert.deepEqual(worker.known(), [n(5), n(6), n(2)]);
});

test("of many new ones a push shows the newest five; the rest do not follow", async () => {
  const items = [9, 8, 7, 6, 5, 4, 3, 2].map((index) => note(index));
  const routes = { [LIST]: { items, nextCursor: null } };
  for (const index of [5, 6, 7, 8, 9]) {
    routes[detail(index)] = note(index);
  }
  const worker = world({ state: knowing([1]), routes });
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [n(5), n(6), n(7), n(8), n(9)]);
  assert.deepEqual(worker.known(), [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n));
});

test("no push shows what is old as new", async () => {
  // Message 2 is unread but from before the floor: it only moved up because newer ones were read.
  const worker = world({
    state: knowing([5], { floor: at(4) }),
    routes: { [LIST]: { items: [note(6), note(5), note(4), note(2)], nextCursor: null }, [detail(6)]: note(6) },
  });
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [n(6)]);
  assert.deepEqual(worker.known(), [n(5), n(6)]);
});

test("if the new ones go beyond what a push reads, everything beyond is old", async () => {
  const items = [9, 8, 7, 6, 5, 4].map((index) => note(index));
  const routes = { [LIST]: { items, nextCursor: "x" } };
  for (const index of [5, 6, 7, 8, 9]) {
    routes[detail(index)] = note(index);
  }
  const worker = world({ state: knowing([1]), routes });
  await worker.dispatch("push");
  assert.equal(worker.state().floor, at(4));

  // If the device knows the end of what it read, the floor stays where it was.
  const overlapping = world({
    state: knowing([4], { floor: at(1) }),
    routes: { [LIST]: { items: [note(5), note(4)], nextCursor: "x" }, [detail(5)]: note(5) },
  });
  await overlapping.dispatch("push");
  assert.equal(overlapping.state().floor, at(1));
});

test("the device remembers a limited amount; what drops out is old", async () => {
  const indexes = Array.from({ length: 100 }, (_, index) => index + 1);
  const routes = {
    [LIST]: { items: [note(102), note(101)], nextCursor: null },
    [detail(101)]: note(101),
    [detail(102)]: note(102),
  };
  const worker = world({ state: knowing(indexes), routes });
  await worker.dispatch("push");
  assert.equal(worker.known().length, 100);
  assert.deepEqual(worker.known().slice(-2), [n(101), n(102)]);
  assert.equal(worker.known()[0], n(3));
  // The floor moves up to the newest one that dropped out: if it stays unread, it does not come back as new.
  assert.equal(worker.state().floor, at(2));

  // The device knows the first two only from an open page: it does not know when they were created.
  const state = knowing(indexes);
  state.known[0].at = null;
  state.known[1].at = null;
  const told = world({ state, routes });
  await told.dispatch("push");
  assert.equal(told.known()[0], n(3));
  assert.equal(told.state().floor, null, "what drops out without a timestamp does not move the floor");
});

test("the push does not show what was deleted meanwhile", async () => {
  const worker = world({
    state: knowing([1]),
    routes: { [LIST]: { items: [note(3), note(2), note(1)] }, [detail(2)]: note(2), [detail(3)]: 404 },
  });
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [n(2)]);
  assert.deepEqual(worker.known(), [n(1), n(2), n(3)]);
});

test("a push with nothing new shows the newest notification again; if all is read, it shows nothing", async () => {
  // The push came after one that already showed everything.
  const worker = world({
    state: knowing([1, 2]),
    routes: { [LIST]: { items: [note(2), note(1)] }, [detail(2)]: note(2) },
  });
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [n(2)]);
  assert.deepEqual(worker.state(), knowing([1, 2]));

  const read = world({ state: knowing([1, 2]), routes: { [LIST]: { items: [], nextCursor: null } } });
  await read.dispatch("push");
  assert.deepEqual(read.made.shown, []);
  assert.deepEqual(read.state(), knowing([1, 2]));
});

test("two pushes in quick succession run one after the other", async () => {
  const worker = world({
    state: knowing([1]),
    routes: { [LIST]: { items: [note(2), note(1)] }, [detail(2)]: note(2) },
  });
  await Promise.all([worker.dispatch("push"), worker.dispatch("push")]);
  // The second reads only once the first has shown and remembered: it finds nothing new.
  assert.deepEqual(worker.made.fetched, [ACCOUNT, LIST, detail(2), ACCOUNT, LIST, detail(2)]);
  assert.deepEqual(tags(worker), [n(2), n(2)]);
  assert.deepEqual(worker.known(), [n(1), n(2)]);
});

test("if the worker does not learn what is new, it only says that there is something", async () => {
  const unknown = {
    title: "Nacho",
    body: "Es gibt Neues für dich.",
    tag: "nacho-new",
    badge: "/badge.png",
    data: { url: "/" },
  };
  const offline = world({ state: knowing([1]) });
  await offline.dispatch("push");
  assert.deepEqual(offline.made.shown, [unknown]);
  assert.deepEqual(offline.state(), knowing([1]));

  const signedOut = world({ state: knowing([1]), routes: { [LIST]: 401 } });
  await signedOut.dispatch("push");
  assert.deepEqual(signedOut.made.shown, [unknown]);

  const english = world({ language: "en-GB" });
  await english.dispatch("push");
  assert.equal(english.made.shown[0].body, "There is something new for you.");
});

test("if only the text is missing, the worker says so for the message: the click finds it", async () => {
  const about = (index) => ({
    title: "Nacho",
    body: "Es gibt Neues für dich.",
    tag: n(index),
    badge: "/badge.png",
    data: { spaceId: SPACE, conversationId: CONVERSATION, messageId: n(index), url: "/" },
  });
  const half = world({
    state: knowing([1]),
    routes: { [LIST]: { items: [note(2), note(1)] }, [detail(2)]: 503 },
  });
  await half.dispatch("push");
  assert.deepEqual(half.made.shown, [about(2)]);
  // Said is said: the next push does not show it as new.
  assert.deepEqual(half.known(), [n(1), n(2)]);

  // What could be fetched is shown; for everything whose text was missing there is one, with the newest of them.
  const mixed = world({
    state: knowing([1]),
    routes: {
      [LIST]: { items: [note(5), note(4), note(3), note(2), note(1)] },
      [detail(2)]: note(2),
      [detail(5)]: note(5),
    },
  });
  await mixed.dispatch("push");
  assert.deepEqual(tags(mixed), [n(2), n(5), n(4)]);
  assert.deepEqual(mixed.made.shown[2], about(4));
  assert.deepEqual(mixed.known(), [1, 2, 3, 4, 5].map(n));
});

test("without storage every push is the first: it shows the newest notification", async () => {
  const worker = world({
    broken: true,
    routes: { [LIST]: { items: [note(5), note(4)] }, [detail(5)]: note(5) },
  });
  await worker.dispatch("push");
  await worker.dispatch("message", { data: { type: "seen", messageId: n(6) } });
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [n(5), n(5)]);
  assert.equal(worker.state(), null);
});

test("the page reports what it heard: a push does not show it as new", async () => {
  const worker = world({
    routes: { [LIST]: { items: [note(7), note(4)] }, [detail(7)]: note(7) },
  });
  await worker.dispatch("message", { data: { type: "seen", messageId: n(4) } });
  await worker.dispatch("message", { data: { type: "seen", messageId: n(2) } });
  await worker.dispatch("message", { data: { type: "seen", messageId: n(4) } });
  assert.deepEqual(worker.state(), {
    account: null,
    started: false,
    floor: null,
    known: [
      { id: n(4), at: null },
      { id: n(2), at: null },
    ],
    badged: false,
  });
  for (const data of [
    null,
    "seen",
    { type: "seen" },
    { type: "seen", messageId: 9 },
    // The worker remembers only a message ID.
    { type: "seen", messageId: "zzz" },
    { type: "seen", messageId: `${n(9)} ` },
    { type: "seen", messageId: `${n(9)}@x`, kind: "reminder", createdAt: at(9) },
    { type: "open", messageId: n(9) },
    { type: "account" },
    { type: "account", accountId: "ada" },
  ]) {
    await worker.dispatch("message", { data });
  }
  assert.deepEqual(worker.known(), [n(4), n(2)]);
  assert.equal(worker.state().account, null);

  // A device that already read pushes shows only what no page knew about.
  const told = world({
    state: knowing([1]),
    routes: { [LIST]: { items: [note(3), note(2), note(1)] }, [detail(3)]: note(3) },
  });
  await told.dispatch("message", { data: { type: "seen", messageId: n(2) } });
  await told.dispatch("push");
  assert.deepEqual(tags(told), [n(3)]);
  // Since the push, the device knows when the reported one was created.
  assert.deepEqual(told.state(), knowing([1, 2, 3]));
});

// The reminder of message n(index), which came due at(second), and what the device knows it by.
const reminder = (index, second) => ({ ...note(index, second), kind: "reminder", title: `Reminder (${index})` });
const reminderKey = (index, second) => `${n(index)}@${Date.parse(at(second))}`;
const reminderDetail = (index) => `/api/v1/spaces/${SPACE}/saved-messages/${n(index)}/notification`;

test("a reminder is something new beside its message, and so is the next one about the same message", async () => {
  // The device knows the message, which is unread and in the list as well.
  const routes = {
    [LIST]: { items: [reminder(1, 9), note(1)] },
    [detail(1)]: note(1),
    // As the API writes it: the same shape as every notification, with the sequence number of the message.
    [reminderDetail(1)]: { ...reminder(1, 9), seq: 4, threadRootId: null },
  };
  const worker = world({ state: knowing([1]), routes, maxActions: 2 });
  await worker.dispatch("push");
  assert.equal(worker.made.shown.length, 1);
  assert.equal(worker.made.shown[0].title, "Reminder (1)");
  assert.equal(worker.made.shown[0].tag, reminderKey(1, 9));
  // Reading the message would change nothing about the reminder: no "Mark as read".
  assert.equal(worker.made.shown[0].actions, undefined);
  assert.equal(worker.made.shown[0].data.seq, undefined);
  assert.deepEqual(worker.known(), [n(1), reminderKey(1, 9)]);

  // A new time, a new reminder: it is shown again, and not in place of the old one, which would not alert.
  routes[LIST] = { items: [reminder(1, 20), note(1)] };
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [reminderKey(1, 9), reminderKey(1, 20)]);
  assert.deepEqual(worker.known(), [n(1), reminderKey(1, 9), reminderKey(1, 20)]);
});

test("a reminder an open page heard of is shown once, and no push shows it as new", async () => {
  const heard = { kind: "reminder", createdAt: at(9) };
  const worker = world({
    state: knowing([1]),
    routes: {
      [LIST]: { items: [note(2), reminder(1, 9), note(1)] },
      [ACCOUNT]: account(),
      [detail(2)]: note(2),
      [reminderDetail(1)]: reminder(1, 9),
    },
  });
  // Its message is known to the device; the reminder is not.
  const [first, second] = [worker.hand(1, channel(), heard), worker.hand(1, channel(), heard)];
  await Promise.all([first.done, second.done]);
  assert.deepEqual(first.port.answers, [SHOWN]);
  assert.deepEqual(second.port.answers, [QUIET]);
  assert.deepEqual(tags(worker), [reminderKey(1, 9)]);
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [reminderKey(1, 9), n(2)]);

  // Where the browser shows nothing, the page only reports it.
  const told = world({
    state: knowing([1]),
    routes: { [LIST]: { items: [note(2), reminder(1, 9), note(1)] }, [detail(2)]: note(2) },
  });
  await told.dispatch("message", { data: { type: "seen", messageId: n(1), ...heard } });
  await told.dispatch("push");
  assert.deepEqual(tags(told), [n(2)]);

  // Dealt with in the meantime: nothing is shown.
  const done = world({ state: knowing([1]), routes: { [ACCOUNT]: account(), [reminderDetail(1)]: 404 } });
  const late = done.hand(1, channel(), heard);
  await late.done;
  assert.deepEqual([done.made.shown, late.port.answers], [[], [QUIET]]);
});

test("what is in storage without a valid shape does not count", async () => {
  const worker = world({
    state: { account: 7, started: "yes", floor: "gestern", known: [null, { id: "x" }, { id: n(1), at: "nie" }, 4] },
    routes: { [LIST]: { items: [note(2), note(1)] }, [detail(2)]: note(2) },
  });
  await worker.dispatch("push");
  // No push has ever read here: it is the first.
  assert.deepEqual(tags(worker), [n(2)]);
  assert.deepEqual(worker.state(), knowing([1, 2]));

  const garbled = world({
    state: "kaputt",
    routes: { [LIST]: { items: [{ messageId: "x" }, null, note(1)] }, [detail(1)]: note(1) },
  });
  await garbled.dispatch("push");
  assert.deepEqual(tags(garbled), [n(1)]);
});

test("after sign-out the worker knows nothing anymore and shows nothing anymore", async () => {
  const worker = world({
    state: knowing([1], { account: ADA }),
    routes: { [LIST]: { items: [note(2), note(1)] }, [detail(2)]: note(2) },
  });
  await worker.dispatch("push");
  assert.deepEqual(worker.known(), [n(1), n(2)]);
  await worker.dispatch("message", { data: { type: "forget" } });
  assert.equal(worker.state(), null);
  assert.deepEqual(worker.made.closed, [n(2)]);
  // Without storage only closing remains.
  const bare = world({ broken: true });
  await bare.dispatch("message", { data: { type: "forget" } });
  assert.deepEqual(bare.made.closed, []);
});

test("if someone else signs in, nothing the device knew and shows belongs to them", async () => {
  const worker = world({
    state: knowing([1]),
    routes: { [LIST]: { items: [note(2), note(1)] }, [detail(2)]: note(2) },
  });
  // The page says who is signed in; what the device knew until then stays.
  await worker.dispatch("message", { data: { type: "account", accountId: ADA } });
  assert.deepEqual(worker.state(), knowing([1], { account: ADA }));
  await worker.dispatch("push");
  await worker.dispatch("message", { data: { type: "account", accountId: ADA } });
  assert.deepEqual(worker.state(), knowing([1, 2], { account: ADA }));
  assert.deepEqual(worker.made.closed, []);

  // The session expired without a sign-out; now Bob is at the device.
  await worker.dispatch("message", { data: { type: "account", accountId: BOB } });
  assert.deepEqual(worker.state(), { account: BOB, started: false, floor: null, known: [], badged: false });
  assert.deepEqual(worker.made.closed, [n(2)]);
});

// A worker that shows notifications 1 to 3 and, of another Space, 4; `unread` is what the API lists afterwards.
async function showing(unread) {
  const other = { ...note(4), spaceId: OTHER_SPACE };
  const routes = {
    [LIST]: { items: [other, note(3), note(2), note(1)] },
    ...Object.fromEntries([1, 2, 3].map((index) => [detail(index), note(index)])),
    [`/api/v1/spaces/${OTHER_SPACE}/notifications/${n(4)}`]: other,
    ...unread,
  };
  const worker = world({ state: knowing([]), routes });
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [n(1), n(2), n(3), n(4)]);
  worker.made.fetched.length = 0;
  return worker;
}

const UNREAD = `/api/v1/notifications?limit=${APP_BADGE_PAGE}`;

test("what was marked as read on some device closes here; what is unread stays", async () => {
  const worker = await showing({ [UNREAD]: { items: [note(2)], nextCursor: null } });
  await worker.dispatch("message", { data: { type: "read" } });
  assert.deepEqual(worker.made.closed, [n(1), n(3), n(4)]);
  assert.deepEqual(worker.made.fetched, [UNREAD]);

  // Nothing is on screen: the worker asks nothing.
  const idle = world();
  await idle.dispatch("message", { data: { type: "read" } });
  assert.deepEqual(idle.made.fetched, []);
});

test("a reminder closes when it is dealt with, and its message when that is read: neither takes the other along", async () => {
  const shown = async (unread) => {
    const routes = {
      [LIST]: { items: [reminder(1, 9), note(1)] },
      [detail(1)]: note(1),
      [reminderDetail(1)]: { ...reminder(1, 9), seq: 4, threadRootId: null },
      [UNREAD]: { items: unread, nextCursor: null },
    };
    const worker = world({ state: knowing([]), routes });
    await worker.dispatch("push");
    assert.deepEqual(tags(worker), [n(1), reminderKey(1, 9)]);
    await worker.dispatch("message", { data: { type: "read" } });
    return worker.made.closed;
  };
  assert.deepEqual(await shown([reminder(1, 9)]), [n(1)]);
  assert.deepEqual(await shown([note(1)]), [reminderKey(1, 9)]);
  assert.deepEqual(await shown([reminder(1, 9), note(1)]), []);
});

test("the worker reads on where one page does not hold all that is unread, up to a limit", async () => {
  const worker = await showing({
    [UNREAD]: { items: [note(9)], nextCursor: "a/b" },
    [`${UNREAD}&cursor=a%2Fb`]: { items: [note(1)], nextCursor: null },
  });
  await worker.dispatch("message", { data: { type: "read" } });
  assert.deepEqual(worker.made.closed, [n(2), n(3), n(4)]);

  const endless = await showing({
    [UNREAD]: { items: [note(9)], nextCursor: "more" },
    [`${UNREAD}&cursor=more`]: { items: [note(8)], nextCursor: "more" },
  });
  await endless.dispatch("message", { data: { type: "read" } });
  assert.equal(endless.made.fetched.length, 5);
  assert.deepEqual(endless.made.closed, [], "what lies beyond may still be unread");
});

test("if the worker cannot learn what is unread, the notifications stay", async () => {
  for (const unread of [{}, { [UNREAD]: 503 }, { [UNREAD]: { error: "odd" } }]) {
    const worker = await showing(unread);
    await worker.dispatch("message", { data: { type: "read" } });
    assert.deepEqual(worker.made.closed, []);
  }
});

const CLICKED = {
  spaceId: SPACE,
  conversationId: CONVERSATION,
  messageId: n(1),
  url: "https://app.example/s/space/c/c1/m/1",
};
const REQUEST = { type: "open", spaceId: SPACE, conversationId: CONVERSATION, messageId: n(1) };

test("a click asks all windows and asks the focused one to open the message", async () => {
  const back = windowClient();
  const front = windowClient({ focused: true });
  const worker = world({ windows: [back, front] });
  const notification = click(CLICKED);
  await worker.dispatch("notificationclick", { notification });
  assert.equal(notification.closed, 1);
  assert.deepEqual(front.asked, [REQUEST]);
  assert.deepEqual(back.asked, [REQUEST]);
  // Both are asked; only one opens the message, and only that one comes to the front.
  await tick();
  assert.deepEqual([front.went, front.focuses], [1, 1]);
  assert.deepEqual([back.went, back.focuses], [0, 0]);
  assert.deepEqual(worker.made.opened, []);
});

test("if the first window cannot open the message, the click asks the next one", async () => {
  // The focused window says no at once (it does not know the Space): the worker does not wait out a timeout for it.
  const front = windowClient({ focused: true, able: false });
  const back = windowClient();
  const worker = world({ windows: [back, front] });
  await worker.dispatch("notificationclick", { notification: click(CLICKED) });
  await tick();
  assert.deepEqual([front.went, front.focuses], [0, 0]);
  assert.deepEqual([back.went, back.focuses], [1, 1]);
  assert.deepEqual(worker.made.opened, []);

  // A silent window does not hold up the others: its timeout runs while they answer.
  const silent = windowClient({ focused: true, able: null });
  const other = windowClient();
  const waiting = world({ windows: [silent, other] });
  const done = waiting.dispatch("notificationclick", { notification: click(CLICKED) });
  await tick();
  assert.equal(other.went, 0, "as long as the focused window can still answer, no other one is asked");
  await waiting.elapse();
  await done;
  await tick();
  assert.deepEqual([other.went, other.focuses], [1, 1]);
  assert.equal(silent.focuses, 0);
  assert.deepEqual(waiting.made.opened, []);
  assert.ok(
    waiting.made.frames.every((ms) => ms < 1000),
    "the timeout stays below the second the browser gives the worker after a click",
  );
});

test("if no window can open the message, the click opens the permalink", async () => {
  const silent = windowClient({ able: null });
  const stranger = windowClient({ able: false });
  const worker = world({ windows: [silent, stranger] });
  const done = worker.dispatch("notificationclick", { notification: click(CLICKED) });
  await worker.elapse();
  await done;
  assert.equal(silent.asked.length, 1);
  assert.deepEqual([silent.focuses, stranger.focuses, stranger.went], [0, 0, 0]);
  assert.deepEqual(worker.made.opened, [CLICKED.url]);

  const alone = world();
  await alone.dispatch("notificationclick", { notification: click(CLICKED) });
  assert.deepEqual(alone.made.opened, [CLICKED.url]);
});

test("the notification without a message only brings a window to the front or opens the application", async () => {
  const back = windowClient();
  const front = windowClient({ focused: true });
  const worker = world({ windows: [back, front] });
  await worker.dispatch("notificationclick", { notification: click({ url: "/" }) });
  assert.deepEqual([front.asked, back.asked], [[], []]);
  assert.deepEqual([front.focuses, back.focuses], [1, 0]);
  assert.deepEqual(worker.made.opened, []);

  const alone = world();
  await alone.dispatch("notificationclick", { notification: click(undefined) });
  assert.deepEqual(alone.made.opened, ["/"]);
});

const account = (notifications = {}) => ({
  notifications: { browser: true, push: true, email: true, ...notifications },
});
// What a page hands over and the worker shows for it.
const shownFor = (index) => ({
  title: `Ada in #general (${index})`,
  body: `Text ${index}`,
  tag: n(index),
  badge: "/badge.png",
  data: {
    spaceId: SPACE,
    conversationId: CONVERSATION,
    messageId: n(index),
    url: `https://app.example/s/space/c/c1/m/${n(index)}`,
  },
});
const SHOWN = { shown: true, sound: false };
const QUIET = { shown: false, sound: false };

test("two pages hand over the same notification: it is shown once, for the page that asked first", async () => {
  const worker = world({
    routes: { [ACCOUNT]: account(), [detail(1)]: note(1) },
    windows: [windowClient(), windowClient()],
  });
  const first = worker.hand(1);
  const second = worker.hand(1);
  await Promise.all([first.done, second.done]);
  assert.deepEqual(worker.made.shown, [shownFor(1)]);
  assert.deepEqual(first.port.answers, [SHOWN]);
  assert.deepEqual(second.port.answers, [QUIET]);
  // Each page hears at once that the worker took its request: a worker of the previous build would say nothing.
  assert.ok(first.port.taken && second.port.taken);
  // The second page's request costs no fetch: the device already knew the notification.
  assert.deepEqual(worker.made.fetched, [ACCOUNT, detail(1)]);
  // A later push does not show it as new either.
  assert.deepEqual(worker.known(), [n(1)]);

  // A page of the previous build only reports what it showed itself: a page asking afterwards has nothing shown.
  const told = world({ routes: { [ACCOUNT]: account(), [detail(2)]: note(2) } });
  await told.dispatch("message", { data: { type: "seen", messageId: n(2) } });
  await told.hand(2).done;
  assert.deepEqual(told.made.shown, []);
});

test("the worker confirms every request at once, even while it is still busy with another", async () => {
  let release;
  const slow = new Promise((resolve) => {
    release = resolve;
  });
  const worker = world({ routes: { [ACCOUNT]: slow, [detail(1)]: note(1), [detail(2)]: note(2) } });
  const first = worker.hand(1);
  const second = worker.hand(2);
  // The first one waits for the account, the second has not been looked at: both pages know already that the worker
  // is not one of the previous build.
  assert.ok(first.port.taken && second.port.taken);
  assert.deepEqual([first.port.answers, second.port.answers], [[], []]);
  release(account());
  await first.done;
  assert.deepEqual(first.port.answers, [SHOWN]);
  await worker.elapse();
  await second.done;
  assert.deepEqual(second.port.answers, [SHOWN]);
});

test("a window the person is looking at keeps every notification back, whatever it shows", async () => {
  const routes = { [ACCOUNT]: account(), [detail(1)]: note(1) };
  const looked = world({ routes, windows: [windowClient(), windowClient({ focused: true })] });
  const { port, done } = looked.hand(1);
  await done;
  assert.deepEqual(looked.made.shown, []);
  assert.deepEqual(port.answers, [QUIET]);
  assert.deepEqual(looked.made.fetched, [], "the worker fetches nothing for someone who is looking");
  // Known all the same: another tab asking afterwards has nothing shown.
  await looked.hand(1).done;
  assert.deepEqual(looked.made.shown, []);
  assert.deepEqual(looked.known(), [n(1)]);

  // A window in the background is no one looking, even if the browser still calls it focused.
  const hidden = world({ routes, windows: [windowClient({ focused: true, visibilityState: "hidden" })] });
  await hidden.hand(1).done;
  assert.deepEqual(hidden.made.shown, [shownFor(1)]);

  // Whoever comes to a window while the account and the text are being fetched sees it there.
  const front = windowClient();
  let looks = 0;
  Object.defineProperty(front, "focused", {
    get: () => {
      looks += 1;
      return looks > 1;
    },
  });
  const arriving = world({ routes, windows: [front] });
  const late = arriving.hand(1);
  await late.done;
  assert.deepEqual(arriving.made.fetched, [ACCOUNT, detail(1)]);
  assert.deepEqual(arriving.made.shown, []);
  assert.deepEqual(late.port.answers, [QUIET]);
});

test("the switches in the profile count at the moment of showing; what the page knows only if the account is missing", async () => {
  // Another tab has switched notifications off: the page that asks does not know yet.
  const off = world({ routes: { [ACCOUNT]: account({ browser: false }), [detail(1)]: note(1) } });
  const asked = off.hand(1, channel(), { browser: true });
  await asked.done;
  assert.deepEqual(off.made.shown, []);
  assert.deepEqual(asked.port.answers, [QUIET]);
  assert.deepEqual(off.made.fetched, [ACCOUNT], "without the switch the worker fetches no text");

  // Switched back on elsewhere: the page's outdated knowledge does not hold it back.
  const on = world({ routes: { [ACCOUNT]: account({ sound: true }), [detail(1)]: note(1) } });
  const back = on.hand(1, channel(), { browser: false, sound: false });
  await back.done;
  assert.deepEqual(on.made.shown, [shownFor(1)]);
  assert.deepEqual(back.port.answers, [{ shown: true, sound: true }]);

  // Without the account, what the page knows applies.
  const unknown = world({ routes: { [ACCOUNT]: 503, [detail(1)]: note(1), [detail(2)]: note(2) } });
  const quiet = unknown.hand(1, channel(), { browser: false, sound: true });
  // What was not shown starts no interval: the next one comes at once.
  const loud = unknown.hand(2, channel(), { browser: true, sound: true });
  await Promise.all([quiet.done, loud.done]);
  assert.deepEqual(quiet.port.answers, [QUIET]);
  assert.deepEqual(unknown.made.shown, [shownFor(2)]);
  assert.deepEqual(loud.port.answers, [{ shown: true, sound: true }]);

  // A pod of an earlier release does not name the sound: it stays off.
  const earlier = world({ routes: { [ACCOUNT]: { notifications: { browser: true } }, [detail(1)]: note(1) } });
  const before = earlier.hand(1, channel(), { sound: true });
  await before.done;
  assert.deepEqual(before.port.answers, [SHOWN]);

  // Without a session, nothing, whatever the page knows: it has not noticed the sign-out yet.
  const signedOut = world({ routes: { [ACCOUNT]: 401, [detail(1)]: note(1) } });
  const late = signedOut.hand(1, channel(), { browser: true });
  await late.done;
  assert.deepEqual(signedOut.made.shown, []);
  assert.deepEqual(late.port.answers, [QUIET]);
  assert.deepEqual(signedOut.made.fetched, [ACCOUNT]);
});

test("if the text is missing, the worker says that there is something new; a deleted message it does not report", async () => {
  const worker = world({ routes: { [ACCOUNT]: account(), [detail(1)]: 503, [detail(2)]: 404 } });
  const failed = worker.hand(1);
  await failed.done;
  assert.deepEqual(worker.made.shown, [
    {
      title: "Nacho",
      body: "Es gibt Neues für dich.",
      tag: n(1),
      badge: "/badge.png",
      data: { spaceId: SPACE, conversationId: CONVERSATION, messageId: n(1), url: "/" },
    },
  ]);
  assert.deepEqual(failed.port.answers, [SHOWN]);
  await worker.elapse();
  const gone = worker.hand(2);
  await gone.done;
  assert.equal(worker.made.shown.length, 1);
  assert.deepEqual(gone.port.answers, [QUIET]);

  // A session that has ended between the switches and the text: nothing, not "something new" for whoever is next.
  const ended = world({ routes: { [ACCOUNT]: account(), [detail(1)]: 401 } });
  const late = ended.hand(1);
  await late.done;
  assert.deepEqual(ended.made.shown, []);
  assert.deepEqual(late.port.answers, [QUIET]);

  // The worker's own text is in the language of the account it has just fetched.
  const english = world({ routes: { [ACCOUNT]: { ...account(), locale: "en" }, [detail(1)]: 503 } });
  await english.hand(1).done;
  assert.equal(english.made.shown[0].body, "There is something new for you.");

  // If the browser does not show it, nothing was shown for the page either.
  const refusing = world({ routes: { [ACCOUNT]: account(), [detail(1)]: note(1) } });
  refusing.made.shown = {
    push() {
      throw new TypeError("no permission");
    },
  };
  const refused = refusing.hand(1);
  await refused.done;
  assert.deepEqual(refused.port.answers, [QUIET]);
});

test("of what pages hand over during an interval, only the newest is shown after it", async () => {
  const routes = { [ACCOUNT]: account() };
  for (const index of [1, 2, 3, 4]) {
    routes[detail(index)] = note(index);
  }
  const worker = world({ routes });
  await worker.hand(1).done;
  assert.deepEqual(tags(worker), [n(1)]);
  const second = worker.hand(2);
  const third = worker.hand(3);
  // The newer one replaces the older one while both wait: the older one's page hears at once that nothing was shown.
  assert.deepEqual(await answered(second.port), [QUIET]);
  assert.deepEqual(third.port.answers, []);
  await worker.elapse();
  await third.done;
  assert.deepEqual(tags(worker), [n(1), n(3)]);
  assert.deepEqual(third.port.answers, [SHOWN]);
  assert.ok(worker.made.frames.includes(1500), "an interval lasts one and a half seconds");
  // Neither does the one that was skipped come later with a push: the device knows it.
  assert.deepEqual(worker.known(), [n(1), n(2), n(3)]);
  // After a quiet interval, the next one is shown at once.
  await worker.elapse();
  await worker.hand(4).done;
  assert.deepEqual(tags(worker), [n(1), n(3), n(4)]);
});

test("the end of an interval waits its turn: a request that came before it still replaces what waits", async () => {
  const routes = { [ACCOUNT]: account() };
  for (const index of [1, 2, 3]) {
    routes[detail(index)] = note(index);
  }
  const worker = world({ routes });
  await worker.hand(1).done;
  const second = worker.hand(2);
  // Once the worker is through with what is in line, the second one waits for the end of the interval.
  await worker.dispatch("message", { data: { type: "seen", messageId: n(8) } });
  // The third one is already in line when the interval ends.
  const third = worker.hand(3);
  await worker.elapse();
  await Promise.all([second.done, third.done]);
  assert.deepEqual(tags(worker), [n(1), n(3)]);
  assert.deepEqual(second.port.answers, [QUIET]);
  assert.deepEqual(third.port.answers, [SHOWN]);
});

test("after sign-out, nothing that waits for its interval is shown any more", async () => {
  const routes = { [ACCOUNT]: account(), [detail(1)]: note(1), [detail(2)]: note(2) };
  const worker = world({ routes });
  await worker.hand(1).done;
  const waiting = worker.hand(2);
  await worker.dispatch("message", { data: { type: "forget" } });
  assert.deepEqual(await answered(waiting.port), [QUIET]);
  await worker.elapse();
  await waiting.done;
  assert.deepEqual(tags(worker), [n(1)]);
  assert.equal(worker.state(), null);

  // The sign-out is still in line behind other work when the interval ends: it comes first all the same.
  const later = world({ routes: { ...routes } });
  await later.hand(1).done;
  const held = later.hand(2);
  await later.dispatch("message", { data: { type: "seen", messageId: n(8) } });
  const busy = later.dispatch("message", { data: { type: "seen", messageId: n(9) } });
  const gone = later.dispatch("message", { data: { type: "forget" } });
  await later.elapse();
  await Promise.all([busy, gone, held.done]);
  assert.deepEqual(tags(later), [n(1)]);
  assert.deepEqual(held.port.answers, [QUIET]);
});

test("what a page sends without the IDs is not read; its page hears that nothing was shown", async () => {
  const worker = world({ routes: { [ACCOUNT]: account(), [detail(1)]: note(1) } });
  for (const fields of [{ messageId: "zzz" }, { spaceId: undefined }, { conversationId: 5 }]) {
    const { port, done } = worker.hand(1, channel(), fields);
    await done;
    assert.deepEqual(port.answers, [QUIET]);
    assert.ok(port.taken);
  }
  assert.deepEqual(worker.made.shown, []);
  assert.equal(worker.state(), null);
});

test("without storage a second page still has nothing shown again", async () => {
  const worker = world({ broken: true, routes: { [ACCOUNT]: account(), [detail(1)]: note(1) } });
  await worker.hand(1).done;
  await worker.elapse();
  const again = worker.hand(1);
  await again.done;
  assert.deepEqual(tags(worker), [n(1)]);
  assert.deepEqual(again.port.answers, [QUIET]);
});

test("the notification shows the writer's picture and the badge, and offers to mark it as read where it can", async () => {
  const pictured = { ...note(1), avatarUrl: "/api/v1/spaces/s/members/m/avatar?v=2", seq: 7, threadRootId: null };
  const worker = world({ maxActions: 2, routes: { [ACCOUNT]: account(), [detail(1)]: pictured } });
  await worker.hand(1).done;
  assert.deepEqual(worker.made.shown, [
    {
      ...shownFor(1),
      icon: "/api/v1/spaces/s/members/m/avatar?v=2",
      actions: [{ action: "read", title: "Als gelesen markieren" }],
      data: { ...shownFor(1).data, seq: 7, threadRootId: null },
    },
  ]);

  // A reply carries its thread; in English the action reads so. Only a picture of this origin is shown.
  const reply = { ...note(2), avatarUrl: "https://elsewhere.example/a.png", seq: 3, threadRootId: n(9) };
  const english = world({
    maxActions: 1,
    language: "en-US",
    routes: { [LIST]: { items: [reply] }, [detail(2)]: reply },
  });
  await english.dispatch("push");
  assert.equal(english.made.shown[0].icon, undefined);
  assert.deepEqual(english.made.shown[0].actions, [{ action: "read", title: "Mark as read" }]);
  assert.deepEqual(english.made.shown[0].data, { ...shownFor(2).data, seq: 3, threadRootId: n(9) });

  // A browser without actions gets none; a pod of an earlier release names no sequence number, so none is offered.
  const plainBrowser = world({ routes: { [ACCOUNT]: account(), [detail(1)]: pictured } });
  await plainBrowser.hand(1).done;
  assert.equal(plainBrowser.made.shown[0].actions, undefined);
  const earlier = world({
    maxActions: 2,
    routes: { [ACCOUNT]: account(), [detail(1)]: { ...note(1), avatarUrl: "//x" } },
  });
  await earlier.hand(1).done;
  assert.deepEqual(earlier.made.shown, [shownFor(1)]);

  // The action is named in the language of the account, where the worker has fetched it.
  const chosen = world({ maxActions: 2, routes: { [ACCOUNT]: { ...account(), locale: "en" }, [detail(1)]: pictured } });
  await chosen.hand(1).done;
  assert.deepEqual(chosen.made.shown[0].actions, [{ action: "read", title: "Mark as read" }]);
  // With `auto`, in the browser's first language that the worker has texts for, as the page chooses its own.
  const browsers = world({
    maxActions: 2,
    language: "fr-FR",
    languages: ["fr-FR", "de-DE", "en-US"],
    routes: { [ACCOUNT]: { ...account(), locale: "auto" }, [detail(1)]: pictured },
  });
  await browsers.hand(1).done;
  assert.deepEqual(browsers.made.shown[0].actions, [{ action: "read", title: "Als gelesen markieren" }]);
});

const CONVERSATION_PATH = `/api/v1/spaces/${SPACE}/conversations/${CONVERSATION}`;
const THREAD_PATH = `${CONVERSATION_PATH}/messages/${n(9)}/thread`;
const reading = (fields = {}) => click({ ...CLICKED, seq: 7, threadRootId: null, ...fields });

test("the action marks the conversation as read up to the message, with the header of a writing request", async () => {
  const notification = reading();
  const worker = world({
    routes: {
      [CONVERSATION_PATH]: { membership: { lastReadSeq: 3 } },
      [`PUT ${CONVERSATION_PATH}/read-state`]: { lastReadSeq: 7 },
    },
  });
  await worker.dispatch("notificationclick", { action: "read", notification });
  assert.deepEqual(worker.made.written, [
    {
      route: `PUT ${CONVERSATION_PATH}/read-state`,
      headers: { Accept: "application/json", "Content-Type": "application/json", "X-Nacho-Csrf": "1" },
      body: { lastReadSeq: 7 },
    },
  ]);
  assert.equal(notification.closed, 1);
  // It opens nothing.
  assert.deepEqual(worker.made.opened, []);

  // A reply: the read state of its thread.
  const reply = reading({ threadRootId: n(9), seq: 2 });
  const threaded = world({
    routes: { [THREAD_PATH]: { following: true, lastReadSeq: 1 }, [`PUT ${THREAD_PATH}/read-state`]: {} },
  });
  await threaded.dispatch("notificationclick", { action: "read", notification: reply });
  assert.deepEqual(threaded.made.fetched, [THREAD_PATH, `PUT ${THREAD_PATH}/read-state`]);
  assert.deepEqual(threaded.made.written[0].body, { lastReadSeq: 2 });
  assert.equal(reply.closed, 1);
});

test("marking as read keeps what was read further, and if it fails the notification stays", async () => {
  // Read further on another device in the meantime: that stays, and the notification closes.
  const further = reading();
  const ahead = world({ routes: { [CONVERSATION_PATH]: { membership: { lastReadSeq: 9 } } } });
  await ahead.dispatch("notificationclick", { action: "read", notification: further });
  assert.deepEqual(ahead.made.written, []);
  assert.equal(further.closed, 1);

  for (const routes of [
    { [CONVERSATION_PATH]: { membership: { lastReadSeq: 3 } }, [`PUT ${CONVERSATION_PATH}/read-state`]: 503 },
    { [CONVERSATION_PATH]: 401 },
    {},
    // Whoever no longer belongs to the conversation has no read state.
    { [CONVERSATION_PATH]: { membership: null } },
  ]) {
    const notification = reading();
    const worker = world({ routes });
    await worker.dispatch("notificationclick", { action: "read", notification });
    assert.equal(notification.closed, 0, JSON.stringify(routes));
    assert.deepEqual(worker.made.shown, [], "nothing is said about it");
  }

  // Without a sequence number there is nothing to mark.
  const unknown = click(CLICKED);
  const bare = world();
  await bare.dispatch("notificationclick", { action: "read", notification: unknown });
  assert.deepEqual(bare.made.fetched, []);
  assert.equal(unknown.closed, 0);
});

// A notification for message n(index) as the list names it, of the given kind.
const ref = (index, kind) => ({ ...note(index), kind });

test("after a push the app's icon counts the unread direct messages and mentions, each message once", async () => {
  const counted = [ref(6, "direct"), ref(4, "mention"), ref(2, "direct")];
  const worker = world({
    badge: true,
    routes: {
      [LIST]: { items: [ref(6, "direct"), ref(5, "thread"), ...counted.slice(1)], nextCursor: null },
      [detail(6)]: note(6),
      [BADGE]: { items: counted, nextCursor: null },
    },
  });
  await worker.dispatch("push");
  // Showing comes first; the icon follows with what is unread by then.
  assert.deepEqual(worker.made.fetched, [ACCOUNT, LIST, detail(6), BADGE]);
  assert.deepEqual(worker.made.badges, [3]);
  // A server of the previous release ignores the kinds and lists all of them: the count leaves out the others, as on
  // the page (src/lib/notifications.ts).
  const everything = [ref(9, "direct"), ref(7, "thread"), ref(5, "message"), ref(3, "mention")];
  const older = world({
    badge: true,
    routes: {
      [LIST]: { items: [ref(9, "direct")], nextCursor: "x" },
      [detail(9)]: note(9),
      [BADGE]: { items: everything, nextCursor: null },
    },
  });
  await older.dispatch("push");
  assert.deepEqual(older.made.badges, [2]);
  assert.equal(badgeCount(everything), 2);
});

test("once everything is read, a push clears the icon", async () => {
  const worker = world({
    badge: true,
    routes: { [LIST]: { items: [], nextCursor: null }, [BADGE]: { items: [], nextCursor: null } },
  });
  await worker.dispatch("push");
  assert.deepEqual(worker.made.shown, []);
  assert.deepEqual(worker.made.badges, [0]);
});

test("if the worker cannot learn what is unread, the icon keeps its number", async () => {
  // No network: the worker says that there is something new, and the icon stays as it is.
  const offline = world({ badge: true });
  await offline.dispatch("push");
  assert.equal(offline.made.shown.length, 1);
  assert.deepEqual(offline.made.badges, []);
  // The session has expired.
  const expired = world({ badge: true, routes: { [LIST]: 401, [BADGE]: 401 } });
  await expired.dispatch("push");
  assert.deepEqual(expired.made.fetched, [ACCOUNT, LIST, BADGE]);
  assert.deepEqual(expired.made.badges, []);
  // A browser that refuses the badge (iOS without the permission) still gets its notification.
  const refusing = world({
    badge: "refuses",
    routes: {
      [LIST]: { items: [ref(1, "direct")], nextCursor: null },
      [detail(1)]: note(1),
      [BADGE]: { items: [ref(1, "direct")], nextCursor: null },
    },
  });
  await refusing.dispatch("push");
  assert.deepEqual(tags(refusing), [n(1)]);
});

test("without the Badging API the worker asks for nothing beyond what it shows", async () => {
  const worker = world({
    routes: { [LIST]: { items: [ref(1, "direct")], nextCursor: null }, [detail(1)]: note(1) },
  });
  await worker.dispatch("push");
  assert.deepEqual(worker.made.fetched, [ACCOUNT, LIST, detail(1)]);
});

test("sign-out and another account take away the number the worker has put on the icon, and only that", async () => {
  // After a push the worker remembers that the icon shows its number.
  const worker = world({
    badge: true,
    state: knowing([], { account: ADA }),
    routes: {
      [LIST]: { items: [ref(1, "direct")], nextCursor: null },
      [detail(1)]: note(1),
      [BADGE]: { items: [ref(1, "direct")], nextCursor: null },
    },
  });
  await worker.dispatch("push");
  assert.equal(worker.state().badged, true);
  await worker.dispatch("message", { data: { type: "forget" } });
  assert.deepEqual(worker.made.badges, [1, 0]);

  // The same account keeps the number; another one does not see it.
  const other = world({ badge: true, state: knowing([1], { account: ADA, badged: true }) });
  await other.dispatch("message", { data: { type: "account", accountId: ADA } });
  assert.deepEqual(other.made.badges, []);
  await other.dispatch("message", { data: { type: "account", accountId: BOB } });
  assert.deepEqual(other.made.badges, [0]);
  assert.equal(other.state().badged, false);

  // A number the page has set is the page's to take away: the worker does not touch the icon.
  const untouched = world({ badge: true, state: knowing([1], { account: ADA }) });
  await untouched.dispatch("message", { data: { type: "account", accountId: BOB } });
  await untouched.dispatch("message", { data: { type: "forget" } });
  assert.deepEqual(untouched.made.badges, []);

  // Once a push has found nothing unread, there is nothing left to take away.
  const empty = world({
    badge: true,
    state: knowing([], { account: ADA, badged: true }),
    routes: { [LIST]: { items: [], nextCursor: null }, [BADGE]: { items: [], nextCursor: null } },
  });
  await empty.dispatch("push");
  assert.equal(empty.state().badged, false);
  await empty.dispatch("message", { data: { type: "forget" } });
  assert.deepEqual(empty.made.badges, [0]);
});

test("the notification of a call that runs offers to join it; the window that opens its entry joins it too", async () => {
  const ringing = { ...note(1), seq: 7, threadRootId: null, callId: n(8) };
  const worker = world({ maxActions: 2, routes: { [ACCOUNT]: account(), [detail(1)]: ringing } });
  await worker.hand(1).done;
  assert.deepEqual(worker.made.shown, [
    {
      ...shownFor(1),
      actions: [{ action: "join", title: "Beitreten" }],
      data: { ...shownFor(1).data, seq: 7, threadRootId: null, callId: n(8) },
    },
  ]);
  const english = world({ maxActions: 1, routes: { [ACCOUNT]: { ...account(), locale: "en" }, [detail(1)]: ringing } });
  await english.hand(1).done;
  assert.deepEqual(english.made.shown[0].actions, [{ action: "join", title: "Join" }]);
  // A call that began with somebody's screen is watched.
  for (const [locale, title] of [
    ["de", "Ansehen"],
    ["en", "Watch"],
  ]) {
    const shared = { ...ringing, callStartedWith: "screen" };
    const watching = world({ maxActions: 1, routes: { [ACCOUNT]: { ...account(), locale }, [detail(1)]: shared } });
    await watching.hand(1).done;
    assert.deepEqual(watching.made.shown[0].actions, [{ action: "join", title }]);
    assert.equal(watching.made.shown[0].data.callId, n(8));
  }
  // A browser without actions keeps the call in the notification's data: a click opens its entry, with the button.
  const plain = world({ routes: { [ACCOUNT]: account(), [detail(1)]: ringing } });
  await plain.hand(1).done;
  assert.equal(plain.made.shown[0].actions, undefined);

  // "Join" asks the windows to open the entry and join the call; a plain click only opens it.
  const front = windowClient({ focused: true });
  const clicked = world({ windows: [front] });
  const notification = click({ ...CLICKED, callId: n(8) });
  await clicked.dispatch("notificationclick", { action: "join", notification });
  assert.equal(notification.closed, 1);
  await clicked.dispatch("notificationclick", { notification: click({ ...CLICKED, callId: n(8) }) });
  assert.deepEqual(front.asked, [{ ...REQUEST, callId: n(8) }, REQUEST]);
  // Without a window, "Join" opens the entry; its button joins.
  const alone = world();
  await alone.dispatch("notificationclick", { action: "join", notification: click({ ...CLICKED, callId: n(8) }) });
  assert.deepEqual(alone.made.opened, [CLICKED.url]);
});

// The account as it says about its quiet time.
function quiet(overrides = {}) {
  return {
    ...account({ sound: true }),
    quietTime: { until: null, reason: null, beginsAt: null, endedAt: null, notifyAnyway: false, ...overrides },
  };
}

test("while the person is not to be disturbed, the worker shows nothing that a page hands over", async () => {
  const routes = {
    [ACCOUNT]: quiet({ until: at(60), reason: "paused" }),
    [detail(1)]: note(1),
    [detail(2)]: note(2),
    [detail(4)]: note(4, 1),
  };
  const worker = world({ routes });
  const first = worker.hand(1);
  assert.deepEqual(await answered(first.port), [{ shown: false, sound: false }]);
  await first.done;
  assert.deepEqual(worker.made.shown, []);
  assert.deepEqual(worker.made.fetched, [ACCOUNT], "no text is fetched");
  // Outside the working hours it is the same.
  routes[ACCOUNT] = quiet({ until: at(60), reason: "working_hours" });
  await worker.hand(3).done;
  assert.deepEqual(worker.made.shown, []);
  // The page reports a message from the quiet time only once it is over: it is not caught up on.
  routes[ACCOUNT] = quiet({ endedAt: at(1) });
  const late = worker.hand(4);
  assert.deepEqual(await answered(late.port), [{ shown: false, sound: false }]);
  await late.done;
  // The next message after the end is shown again, with its sound.
  const next = worker.hand(2);
  assert.deepEqual(await answered(next.port), [{ shown: true, sound: true }]);
  await next.done;
  assert.deepEqual(tags(worker), [n(2)]);
});

test("a push that arrives during a quiet time shows nothing, and the icon still counts", async () => {
  const worker = world({
    state: knowing([1]),
    badge: true,
    routes: {
      [ACCOUNT]: quiet({ until: at(60), reason: "paused" }),
      [LIST]: { items: [note(2), note(1)] },
      [detail(2)]: note(2),
      [BADGE]: { items: [{ ...note(2), kind: "direct" }] },
    },
  });
  await worker.dispatch("push");
  assert.deepEqual(worker.made.shown, []);
  assert.deepEqual(worker.made.badges, [1]);
  // Not even that there is something, where the list is missing.
  const listless = world({ routes: { [ACCOUNT]: quiet({ until: at(60), reason: "paused" }), [LIST]: 503 } });
  await listless.dispatch("push");
  assert.deepEqual(listless.made.shown, []);
});

test("after a quiet time a push shows only what came since, and never again what came before", async () => {
  const routes = {
    [ACCOUNT]: quiet({ endedAt: at(3) }),
    [LIST]: { items: [note(4), note(3), note(2), note(1)] },
    [detail(4)]: note(4),
  };
  const worker = world({ state: knowing([1]), routes });
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [n(4)]);
  assert.equal(worker.state().floor, at(3));
  // The same holds when the account cannot be fetched the next time.
  delete routes[ACCOUNT];
  routes[LIST] = { items: [note(5), note(4), note(3), note(2), note(1)] };
  routes[detail(5)] = note(5);
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [n(4), n(5)]);
  // Everything still unread is from before: nothing to say.
  const missed = world({
    state: knowing([1]),
    routes: { [ACCOUNT]: quiet({ endedAt: at(9) }), [LIST]: { items: [note(3), note(2)] }, [detail(3)]: note(3) },
  });
  await missed.dispatch("push");
  assert.deepEqual(missed.made.shown, []);
  // A device's first push goes by the end as well.
  const first = world({
    routes: { [ACCOUNT]: quiet({ endedAt: at(3) }), [LIST]: { items: [note(4), note(3)] }, [detail(4)]: note(4) },
  });
  await first.dispatch("push");
  assert.deepEqual(tags(first), [n(4)]);
  assert.equal(first.state().floor, at(3));
});
