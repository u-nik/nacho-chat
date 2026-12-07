import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Der Service Worker ist kein Modul und liegt nicht in src/lib: Er läuft hier in einem eigenen Kontext, mit Stand-ins für alles, was ihm der Browser gibt.
const SOURCE = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");

const tick = () => new Promise((resolve) => setImmediate(resolve));

// Was im Kontext des Workers entstand, hat dessen Prototypen: Verglichen wird die Kopie.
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

// Die Kennungen von Nachrichten, in der Reihenfolge, in der sie geschrieben wurden: n(1) vor n(2).
const n = (index) => `00000000-0000-7000-8000-${String(index).padStart(12, "0")}`;
const SPACE = "00000000-0000-7000-8000-0000000000a1";
const CONVERSATION = "00000000-0000-7000-8000-0000000000c1";
const ADA = "00000000-0000-7000-8000-0000000000ad";
const BOB = "00000000-0000-7000-8000-0000000000b0";
const LIST = "/api/v1/notifications?limit=20";
// Der Augenblick, in dem eine Benachrichtigung entstand: at(1) vor at(2).
const at = (second) => new Date(Date.UTC(2030, 2, 5, 12, 0, 0) + second * 1000).toISOString();

// Eine Benachrichtigung zur Nachricht n(index), entstanden at(second): ohne Angabe in der Reihenfolge der Nachrichten.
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

// Was ein Gerät weiß, das schon einen Push gelesen hat.
function knowing(indexes, overrides = {}) {
  return {
    account: null,
    started: true,
    floor: null,
    known: indexes.map((index) => ({ id: n(index), at: at(index) })),
    ...overrides,
  };
}

// Die Welt eines Workers: `routes` nennt je Pfad, was die API antwortet (ein Status oder ein Körper); was fehlt, scheitert wie ein Abruf ohne Netz.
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
      // Was noch auf dem Bildschirm steht: alles, was gezeigt und nicht geschlossen wurde.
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
      assert.equal(options.signal.ms, 5000, "jeder Abruf hat eine Frist");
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
  // Lässt die Frist verstreichen, die der Worker einem Fenster gibt.
  async function elapse() {
    while (!made.timers.some((timer) => timer !== null)) {
      await tick();
    }
    for (const timer of made.timers.splice(0)) {
      timer?.run();
    }
  }
  const read = () => (stored.has("state") ? plain(stored.get("state")) : null);
  // Die Nachrichten, von denen das Gerät weiß, die älteste zuerst.
  const known = () => (read()?.known ?? []).map((entry) => entry.id);
  return { made, dispatch, elapse, state: read, known };
}

function detail(index) {
  return `/api/v1/spaces/${SPACE}/notifications/${n(index)}`;
}

const tags = (worker) => worker.made.shown.map((shown) => shown.tag);

// Ein Fenster, wie der Worker es sieht. `able`: Die Seite sagt, ob sie die Nachricht öffnen kann; null: Sie antwortet nicht (ohne Anmeldung, noch am Laden). `went` zählt, wie oft der Worker sie dann gebeten hat.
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

test("eine neue Fassung löst die alte sofort ab und übernimmt die offenen Seiten", async () => {
  const worker = world();
  await worker.dispatch("install");
  await worker.dispatch("activate");
  assert.equal(worker.made.skipped, 1);
  assert.equal(worker.made.claimed, 1);
});

test("der erste Push eines Geräts zeigt nur die neueste Benachrichtigung und merkt sich, was er vorfand", async () => {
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

  // Gibt es mehr Ungelesenes, als der Push liest, ist alles dahinter alt: Es kommt später nicht als neu wieder.
  const full = world({
    routes: { [LIST]: { items: [note(5), note(4), note(3)], nextCursor: "x" }, [detail(5)]: note(5) },
  });
  await full.dispatch("push");
  assert.deepEqual(full.state(), knowing([3, 4, 5], { floor: at(3) }));
});

test("danach zeigt ein Push, was das Gerät noch nicht kennt, in der Reihenfolge des Entstehens", async () => {
  // Die Benachrichtigung zur älteren Nachricht 2 entstand zuletzt: Ihr Job kam später an die Reihe.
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

test("von vielen Neuen zeigt ein Push die neuesten fünf; die übrigen kommen nicht nach", async () => {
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

test("was alt ist, zeigt kein Push als neu", async () => {
  // Nachricht 2 ist ungelesen, aber von vor der Grenze: Sie rückte nur nach, weil Neueres gelesen wurde.
  const worker = world({
    state: knowing([5], { floor: at(4) }),
    routes: { [LIST]: { items: [note(6), note(5), note(4), note(2)], nextCursor: null }, [detail(6)]: note(6) },
  });
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [n(6)]);
  assert.deepEqual(worker.known(), [n(5), n(6)]);
});

test("reicht das Neue über das hinaus, was ein Push liest, ist alles dahinter alt", async () => {
  const items = [9, 8, 7, 6, 5, 4].map((index) => note(index));
  const routes = { [LIST]: { items, nextCursor: "x" } };
  for (const index of [5, 6, 7, 8, 9]) {
    routes[detail(index)] = note(index);
  }
  const worker = world({ state: knowing([1]), routes });
  await worker.dispatch("push");
  assert.equal(worker.state().floor, at(4));

  // Kennt das Gerät das Ende dessen, was es las, bleibt die Grenze, wo sie war.
  const overlapping = world({
    state: knowing([4], { floor: at(1) }),
    routes: { [LIST]: { items: [note(5), note(4)], nextCursor: "x" }, [detail(5)]: note(5) },
  });
  await overlapping.dispatch("push");
  assert.equal(overlapping.state().floor, at(1));
});

test("das Gerät merkt sich eine begrenzte Menge; was herausfällt, ist alt", async () => {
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
  // Die Grenze rückt bis zur jüngsten, die herausfiel: Bleibt sie ungelesen, kommt sie nicht als neu wieder.
  assert.equal(worker.state().floor, at(2));

  // Die ersten beiden kennt das Gerät nur von einer offenen Seite: Wann sie entstanden, weiß es nicht.
  const state = knowing(indexes);
  state.known[0].at = null;
  state.known[1].at = null;
  const told = world({ state, routes });
  await told.dispatch("push");
  assert.equal(told.known()[0], n(3));
  assert.equal(told.state().floor, null, "was ohne Augenblick herausfällt, verschiebt die Grenze nicht");
});

test("was inzwischen gelöscht ist, zeigt der Push nicht", async () => {
  const worker = world({
    state: knowing([1]),
    routes: { [LIST]: { items: [note(3), note(2), note(1)] }, [detail(2)]: note(2), [detail(3)]: 404 },
  });
  await worker.dispatch("push");
  assert.deepEqual(tags(worker), [n(2)]);
  assert.deepEqual(worker.known(), [n(1), n(2), n(3)]);
});

test("ein Push ohne Neues zeigt die neueste Benachrichtigung noch einmal; ist alles gelesen, zeigt er nichts", async () => {
  // Der Push kam hinter einem her, der schon alles gezeigt hat.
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

test("zwei Pushes kurz nacheinander laufen nacheinander", async () => {
  const worker = world({
    state: knowing([1]),
    routes: { [LIST]: { items: [note(2), note(1)] }, [detail(2)]: note(2) },
  });
  await Promise.all([worker.dispatch("push"), worker.dispatch("push")]);
  // Der zweite liest erst, wenn der erste gezeigt und sich gemerkt hat: Er findet nichts Neues.
  assert.deepEqual(worker.made.fetched, [LIST, detail(2), LIST, detail(2)]);
  assert.deepEqual(tags(worker), [n(2), n(2)]);
  assert.deepEqual(worker.known(), [n(1), n(2)]);
});

test("erfährt der Worker nicht, was neu ist, sagt er nur, dass es etwas gibt", async () => {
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

test("fehlt nur der Text, sagt der Worker es zur Nachricht: Der Klick findet sie", async () => {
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
  // Gesagt ist gesagt: Der nächste Push zeigt sie nicht als neu.
  assert.deepEqual(half.known(), [n(1), n(2)]);

  // Was zu holen war, steht da; für alles, dessen Text fehlte, steht eine, mit der neuesten davon.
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

test("ohne Speicher ist jeder Push der erste: Er zeigt die neueste Benachrichtigung", async () => {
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

test("die Seite meldet, was sie gehört hat: Ein Push zeigt es nicht als neu", async () => {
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
    // Nur die Kennung einer Nachricht merkt sich der Worker.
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

  // Ein Gerät, das schon Pushes las, zeigt nur, wovon keine Seite wusste.
  const told = world({
    state: knowing([1]),
    routes: { [LIST]: { items: [note(3), note(2), note(1)] }, [detail(3)]: note(3) },
  });
  await told.dispatch("message", { data: { type: "seen", messageId: n(2) } });
  await told.dispatch("push");
  assert.deepEqual(tags(told), [n(3)]);
  // Wann die gemeldete entstand, weiß das Gerät seit dem Push.
  assert.deepEqual(told.state(), knowing([1, 2, 3]));
});

test("was im Speicher steht und keine Gestalt hat, zählt nicht", async () => {
  const worker = world({
    state: { account: 7, started: "yes", floor: "gestern", known: [null, { id: "x" }, { id: n(1), at: "nie" }, 4] },
    routes: { [LIST]: { items: [note(2), note(1)] }, [detail(2)]: note(2) },
  });
  await worker.dispatch("push");
  // Kein Push hat hier je gelesen: Es ist der erste.
  assert.deepEqual(tags(worker), [n(2)]);
  assert.deepEqual(worker.state(), knowing([1, 2]));

  const garbled = world({
    state: "kaputt",
    routes: { [LIST]: { items: [{ messageId: "x" }, null, note(1)] }, [detail(1)]: note(1) },
  });
  await garbled.dispatch("push");
  assert.deepEqual(tags(garbled), [n(1)]);
});

test("nach der Abmeldung weiß der Worker von nichts mehr und zeigt nichts mehr", async () => {
  const worker = world({
    state: knowing([1], { account: ADA }),
    routes: { [LIST]: { items: [note(2), note(1)] }, [detail(2)]: note(2) },
  });
  await worker.dispatch("push");
  assert.deepEqual(worker.known(), [n(1), n(2)]);
  await worker.dispatch("message", { data: { type: "forget" } });
  assert.equal(worker.state(), null);
  assert.deepEqual(worker.made.closed, [n(2)]);
  // Ohne Speicher bleibt nur, was zu schließen ist.
  const bare = world({ broken: true });
  await bare.dispatch("message", { data: { type: "forget" } });
  assert.deepEqual(bare.made.closed, []);
});

test("meldet sich jemand anderes an, gehört ihm nichts von dem, was das Gerät wusste und zeigt", async () => {
  const worker = world({
    state: knowing([1]),
    routes: { [LIST]: { items: [note(2), note(1)] }, [detail(2)]: note(2) },
  });
  // Die Seite sagt, wer angemeldet ist; was das Gerät bis dahin wusste, bleibt.
  await worker.dispatch("message", { data: { type: "account", accountId: ADA } });
  assert.deepEqual(worker.state(), knowing([1], { account: ADA }));
  await worker.dispatch("push");
  await worker.dispatch("message", { data: { type: "account", accountId: ADA } });
  assert.deepEqual(worker.state(), knowing([1, 2], { account: ADA }));
  assert.deepEqual(worker.made.closed, []);

  // Die Session lief ab, ohne Abmeldung; jetzt sitzt Bob am Gerät.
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

test("ein Klick fragt alle Fenster und bittet das mit Fokus, die Nachricht zu öffnen", async () => {
  const back = windowClient();
  const front = windowClient({ focused: true });
  const worker = world({ windows: [back, front] });
  const notification = click(CLICKED);
  await worker.dispatch("notificationclick", { notification });
  assert.equal(notification.closed, 1);
  assert.deepEqual(front.asked, [REQUEST]);
  assert.deepEqual(back.asked, [REQUEST]);
  // Gefragt sind beide; die Nachricht öffnet nur eines, und nur das kommt nach vorn.
  await tick();
  assert.deepEqual([front.went, front.focuses], [1, 1]);
  assert.deepEqual([back.went, back.focuses], [0, 0]);
  assert.deepEqual(worker.made.opened, []);
});

test("kann das erste Fenster die Nachricht nicht öffnen, bittet der Klick das nächste", async () => {
  // Das Fenster mit Fokus sagt sofort nein (es kennt den Space nicht): Darauf wartet der Worker keine Frist.
  const front = windowClient({ focused: true, able: false });
  const back = windowClient();
  const worker = world({ windows: [back, front] });
  await worker.dispatch("notificationclick", { notification: click(CLICKED) });
  await tick();
  assert.deepEqual([front.went, front.focuses], [0, 0]);
  assert.deepEqual([back.went, back.focuses], [1, 1]);
  assert.deepEqual(worker.made.opened, []);

  // Ein stummes Fenster hält die anderen nicht auf: Seine Frist läuft, während sie antworten.
  const silent = windowClient({ focused: true, able: null });
  const other = windowClient();
  const waiting = world({ windows: [silent, other] });
  const done = waiting.dispatch("notificationclick", { notification: click(CLICKED) });
  await tick();
  assert.equal(other.went, 0, "solange das Fenster mit Fokus noch antworten kann, ist kein anderes gebeten");
  await waiting.elapse();
  await done;
  await tick();
  assert.deepEqual([other.went, other.focuses], [1, 1]);
  assert.equal(silent.focuses, 0);
  assert.deepEqual(waiting.made.opened, []);
  assert.ok(
    waiting.made.frames.every((ms) => ms < 1000),
    "die Frist bleibt unter der Sekunde, die der Browser dem Worker nach einem Klick lässt",
  );
});

test("kann kein Fenster die Nachricht öffnen, öffnet der Klick den Permalink", async () => {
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

test("die Benachrichtigung ohne Nachricht holt nur ein Fenster nach vorn oder öffnet die Anwendung", async () => {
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
