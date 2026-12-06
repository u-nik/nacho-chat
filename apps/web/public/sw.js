// Der Service Worker von Nacho (docs/spezifikation.md 3.14): Er zeigt Benachrichtigungen und öffnet die Anwendung. Er puffert nichts und beantwortet keinen Abruf der Seite. Ein Push trägt keine Nutzlast, er weckt nur: Was neu ist, fragt der Worker bei der API, mit der Session des Browsers.

const DATABASE = "nacho-notifications";
const STORE = "state";
const STATE = "state";
// So viele Benachrichtigungen liest ein Push von der API: die neuesten, eine Seite.
const PAGE = 20;
// So viele davon zeigt er höchstens: die neuesten.
const BATCH = 5;
// Von so vielen Benachrichtigungen weiß der Worker, dass dieses Gerät sie kennt.
const KNOWN = 100;
// So lange hat ein offenes Fenster Zeit zu sagen, ob es die Nachricht öffnen kann. Nach einem Klick lässt der Browser den Worker nur kurz ein Fenster öffnen oder nach vorn holen (Firefox: eine Sekunde); die Frist bleibt darunter.
const ANSWER_MS = 500;
// So lange wartet der Worker auf eine Antwort der API: Ein Push gibt ihm nur begrenzt Zeit.
const FETCH_MS = 5000;
// Die Kennung einer Nachricht oder eines Accounts. Nur so etwas merkt sich der Worker.
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isId(value) {
  return typeof value === "string" && ID.test(value);
}

function isMoment(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

self.addEventListener("install", () => {
  // Eine neue Fassung löst die alte sofort ab: Sie hält keinen Zustand, auf den eine Seite baut.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Was dieses Gerät weiß. `known`: die Benachrichtigungen, die es gezeigt oder von einer offenen Seite gemeldet bekommen hat, die älteste zuerst, jede mit dem Augenblick ihres Entstehens, soweit bekannt. `floor`: Was nicht später entstand, ist alt und wird nicht mehr gezeigt. `started`: Ein Push hat hier schon einmal gelesen, was es gibt. `account`: wem das alles gehört. Die Benachrichtigungen entstehen nicht in der Reihenfolge ihrer Nachrichten; ein einzelner Stand („bis hierher“) überginge deshalb, was zu einer älteren Nachricht später kommt.
function fresh() {
  return { account: null, started: false, floor: null, known: [] };
}

// Was im Speicher steht, hat niemand geprüft: Gelesen wird nur, was die Gestalt hat.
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

// Merkt sich, wovon das Gerät jetzt weiß. Was dafür aus der Menge fällt, ist alt: Die Grenze rückt bis zu ihm, damit es nicht als neu wiederkommt.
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

// Ohne Speicher weiß das Gerät von nichts: Jeder Push ist dann sein erster.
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

// Ändert den Zustand in einer Transaktion: gelesen, geändert, geschrieben. `change` gibt zurück, was danach gilt; null löscht ihn.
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
    // Ohne Speicher bleibt nichts zu merken.
  }
}

// Was der Worker tut, tut er nacheinander: Zwei Pushes kurz hintereinander läsen sonst denselben Zustand und zeigten dasselbe, und eine Abmeldung überholte den Push, der noch zeigt.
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

// Die Person hat sich abgemeldet: Was dieses Gerät zu ihrem Account wusste und noch zeigt, verschwindet.
async function forget() {
  await changeState(() => null);
  await closeAll();
}

// Eine Seite sagt, wer angemeldet ist. Ist es jemand anderes als zuletzt (die Session lief ab, ohne Abmeldung), gehört nichts von dem, was das Gerät weiß und zeigt, zu diesem Account.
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

// Dieselbe Gestalt gibt die Seite einer Benachrichtigung, die sie selbst zeigt (src/lib/notifications.ts): Der Klick liest `data`.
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

// Wo der Worker nicht erfährt, was neu ist (kein Netz, Session abgelaufen), sagt er nur, dass es etwas gibt: Ein Push ohne Benachrichtigung kostet den Browser das Vertrauen in die Anwendung. Weiß er, um welche Nachricht es geht, und nur ihr Text fehlt, öffnet der Klick sie in einem offenen Fenster.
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
  // Die API nennt die neueste Benachrichtigung zuerst.
  const refs = list !== null && typeof list === "object" && Array.isArray(list.items) ? list.items.filter(isRef) : [];
  if (refs.length === 0) {
    // Inzwischen ist alles gelesen.
    return;
  }
  const more = typeof list.nextCursor === "string";
  const oldest = refs[refs.length - 1];
  const known = new Set(state.known.map((entry) => entry.id));
  const news = refs.filter((ref) => !known.has(ref.messageId) && isAfter(ref.createdAt, state.floor));
  // Der erste Push eines Geräts zeigt nur die neueste: Sonst zeigte es alles Ungelesene der letzten Wochen auf einmal. Danach zeigt jeder, was das Gerät noch nicht kennt, in der Reihenfolge des Entstehens.
  let picked = state.started ? news.slice(0, BATCH).reverse() : [];
  if (picked.length === 0) {
    // Nichts Neues: Der Push kam hinter einem her, der es schon gezeigt hat, oder eine offene Seite wusste davon. Der Browser will zu jedem Push eine Benachrichtigung sehen; die neueste steht deshalb noch einmal da, an ihrer alten Stelle und ohne neues Signal.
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
      // 404: Die Nachricht ist inzwischen gelöscht, oder die Person gehört nicht mehr dazu. Alles andere ist ein Abruf, der scheiterte.
      failed = picked[index];
    }
  }
  if (failed !== null) {
    // Eine für alle, deren Text fehlte, mit der neuesten von ihnen.
    await showUnknown(failed);
  }
  const entries = (found) => found.map((ref) => ({ id: ref.messageId, at: ref.createdAt }));
  await changeState((next) => {
    if (!next.started) {
      // Was der erste Push vorfand, kennt das Gerät; was nicht mehr auf die Seite passte, ist alt.
      next.started = true;
      next.floor = more ? oldest.createdAt : null;
      remember(next, entries(refs.toReversed()));
      return next;
    }
    // Wovon bisher nur eine Seite wusste, hat jetzt seinen Augenblick.
    remember(next, entries(refs.filter((ref) => next.known.some((entry) => entry.id === ref.messageId))));
    remember(next, entries([...news.toReversed(), ...picked]));
    if (more && news.includes(oldest) && isAfter(oldest.createdAt, next.floor)) {
      // Das Neue reicht über die Seite hinaus: Was dahinter liegt, zeigt das Gerät nicht mehr.
      next.floor = oldest.createdAt;
    }
    return next;
  });
}

self.addEventListener("push", (event) => {
  event.waitUntil(inTurn(announce));
});

// Eine offene Seite hört jede Benachrichtigung über ihre Verbindung und meldet sie: Ein späterer Push zeigt sie nicht als neu. Sie sagt auch, wer angemeldet ist und wann sich die Person abmeldet.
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

// Fragt ein Fenster, ob es die Nachricht öffnen kann. Eine Seite der Anwendung sagt sofort ja oder nein; eine, die nicht antwortet (ohne Anmeldung, noch am Laden), gilt nach der Frist als nein. Wer ja sagt, wartet auf dem Kanal, den die Antwort hier zurückgibt, auf das Wort, es zu tun.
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
  // Das Fenster, vor dem jemand sitzt, zuerst.
  const ordered = [...windows.filter((client) => client.focused), ...windows.filter((client) => !client.focused)];
  if (typeof given.messageId !== "string") {
    // Ohne Nachricht (showUnknown) gibt es nichts zu öffnen: Ein Fenster kommt nur nach vorn.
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
  // Alle zugleich gefragt: Ein Fenster, das nicht antwortet, hält die anderen nicht auf. Gebeten wird das erste, das kann.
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
