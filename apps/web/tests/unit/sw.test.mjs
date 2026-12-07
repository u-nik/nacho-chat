import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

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
const CONVERSATION = "00000000-0000-7000-8000-0000000000c1";
const ADA = "00000000-0000-7000-8000-0000000000ad";
const BOB = "00000000-0000-7000-8000-0000000000b0";
const LIST = "/api/v1/notifications?limit=20";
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
    ...overrides,
  };
}

// A worker's world: `routes` names per path what the API answers (a status or a body); anything missing fails like
// a fetch without network.
function world({ state = null, routes = {}, windows = [], language = "de-DE", broken = false } = {}) {
  const stored = new Map(state === null ? [] : [["state", state]]);
  const listeners = {};
  const made = { fetched: [], shown: [], opened: [], timers: [], frames: [], claimed: 0, skipped: 0, closed: [] };
  const self = {
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
    skipWaiting: () => {
      made.skipped += 1;
    },
    navigator: { language },
    registration: {
      showNotification: async (title, options) => {
        made.shown.push(plain({ title, ...options }));
      },
      // What is still on screen: everything shown and not closed.
      getNotifications: async () =>
        made.shown
          .filter((shown) => !made.closed.includes(shown.tag))
          .map((shown) => ({ tag: shown.tag, close: () => made.closed.push(shown.tag) })),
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
      made.fetched.push(path);
      assert.equal(options.credentials, "same-origin");
      assert.equal(options.signal.ms, 5000, "every fetch has a timeout");
      const answer = routes[path];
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
  return { made, dispatch, elapse, state: read, known };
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
  assert.deepEqual(worker.made.fetched, [LIST, detail(5)]);
  assert.deepEqual(worker.made.shown, [
    {
      title: "Ada in #general (5)",
      body: "Text 5",
      tag: n(5),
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
  assert.deepEqual(worker.made.fetched, [LIST, detail(2), LIST, detail(2)]);
  assert.deepEqual(tags(worker), [n(2), n(2)]);
  assert.deepEqual(worker.known(), [n(1), n(2)]);
});

test("if the worker does not learn what is new, it only says that there is something", async () => {
  const unknown = { title: "Nacho", body: "Es gibt Neues für dich.", tag: "nacho-new", data: { url: "/" } };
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
  });
  for (const data of [
    null,
    "seen",
    { type: "seen" },
    { type: "seen", messageId: 9 },
    // The worker remembers only a message ID.
    { type: "seen", messageId: "zzz" },
    { type: "seen", messageId: `${n(9)} ` },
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
  assert.deepEqual(worker.state(), { account: BOB, started: false, floor: null, known: [] });
  assert.deepEqual(worker.made.closed, [n(2)]);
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
