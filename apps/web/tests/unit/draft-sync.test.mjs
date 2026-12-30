import assert from "node:assert/strict";
import test from "node:test";
import { DRAFT_GUARD_MS, DRAFT_RETRY_MS, DRAFT_SAVE_DELAY_MS } from "../../src/constants/chat.ts";
import { LIMITS } from "../../src/constants/limits.ts";
import { createDraftSync } from "../../src/lib/draft-sync.ts";
import { placeKey, withDraft } from "../../src/lib/message-drafts.ts";

const SPOT = { spaceId: "s1", conversationId: "c1", threadRootId: null };
const THREAD = { spaceId: "s1", conversationId: "c1", threadRootId: "n1" };
const START = Date.parse("2030-03-06T08:00:00.000Z");

const words = (text) => ({ text, mentions: { ranges: [], known: [] } });

// A clock everybody shares; time passes only here, and what is due runs in order.
function clock() {
  let now = START;
  const timers = new Set();
  const settle = async () => {
    for (let turn = 0; turn < 20; turn += 1) {
      await Promise.resolve();
    }
  };
  return {
    now: () => now,
    after: (ms, run) => {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    settle,
    pass: async (ms) => {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter((timer) => timer.at <= end).sort((left, right) => left.at - right.at)[0];
        if (due === undefined) {
          break;
        }
        timers.delete(due);
        now = Math.max(now, due.at);
        due.run();
        await settle();
      }
      now = end;
      await settle();
    },
  };
}

// The server as the client sees it: the later change wins unless it goes on from the stored state (chat/drafts.go).
function server(time) {
  const drafts = new Map();
  const devices = new Set();
  let versions = 0;
  const api = {
    drafts,
    devices,
    requests: [],
    // What every request fails on.
    failing: null,
    list: () => [...drafts.values()],
    tell: (spot, version) => {
      for (const device of devices) {
        if (!device.cutOff) {
          device.sync.heard(spot, version);
        }
      }
    },
    yields: (stored, { ageMs, replaces }) =>
      Date.parse(stored.changedAt) > time.now() - ageMs && replaces !== stored.version,
    put: (spot, content, origin) => {
      api.requests.push(["put", placeKey(spot), content.text]);
      if (api.failing !== null) {
        throw api.failing;
      }
      const key = placeKey(spot);
      const stored = drafts.get(key);
      if (stored !== undefined) {
        const same = stored.text === content.text && stored.fileCount === content.fileCount;
        if (same || api.yields(stored, origin)) {
          return stored;
        }
      } else if (drafts.size >= LIMITS.draftsPerMember) {
        throw "limit";
      }
      versions += 1;
      const saved = {
        conversationId: spot.conversationId,
        threadRootId: spot.threadRootId,
        ...content,
        version: `v${versions}`,
        changedAt: new Date(time.now() - origin.ageMs).toISOString(),
      };
      drafts.set(key, saved);
      api.tell(spot, saved.version);
      return saved;
    },
    remove: (spot, origin) => {
      api.requests.push(["delete", placeKey(spot)]);
      if (api.failing !== null) {
        throw api.failing;
      }
      const stored = drafts.get(placeKey(spot));
      if (stored !== undefined && api.yields(stored, origin)) {
        return stored;
      }
      api.gone(spot);
      return null;
    },
    gone: (spot) => {
      if (drafts.delete(placeKey(spot))) {
        api.tell(spot, null);
      }
    },
  };
  return api;
}

// A device with its storage, its cache and its line of requests per conversation. `hold`: nothing goes out for now.
function device(time, remote, { stored = new Map(), loaded = true, conversations = {} } = {}) {
  const storage = new Map(stored);
  const waiting = [];
  let working = false;
  const it = {
    storage,
    list: loaded ? remote.list() : undefined,
    held: false,
    // The connection breaks after a request has arrived: no answer to it, and no event.
    cutOff: false,
    // The connection breaks before a save arrives.
    lost: false,
    // The answers to the saves wait for this.
    answers: Promise.resolve(),
    // Whether the list can be loaded.
    loads: true,
    attached: 0,
    conversations: { c1: "open", c2: "open", ...conversations },
    // The next request answers only once this has been called.
    work: async () => {
      if (working || it.held) {
        return;
      }
      working = true;
      while (waiting.length > 0 && !it.held) {
        await waiting.shift()();
      }
      working = false;
    },
    // A message: it goes out in the same line and takes the draft along.
    message: (spot, ok = true, keepDraft = false) => {
      waiting.push(async () => {
        if (ok && !keepDraft) {
          remote.gone(spot);
        }
        await Promise.resolve();
        if (!keepDraft) {
          it.sync[ok ? "sent" : "failed"](spot);
        }
      });
      void it.work();
    },
    reload: () => {
      it.list = remote.list();
      it.sync.savedChanged("s1");
    },
    text: (spot = SPOT) => it.sync.draft(spot).text,
  };
  it.sync = createDraftSync({
    now: time.now,
    after: time.after,
    stored: () => new Map(storage),
    store: (key, draft) => (draft === null ? storage.delete(key) : storage.set(key, draft)),
    saved: () => it.list,
    loading: () => false,
    load: () => it.loads && it.reload(),
    reload: () => void Promise.resolve().then(it.reload),
    refresh: async () => {
      if (it.cutOff || remote.failing !== null) {
        throw "later";
      }
      it.reload();
    },
    write: (spot, saved) => {
      it.list = withDraft(it.list, placeKey(spot), saved);
    },
    enqueue: (_conversationId, run) => {
      waiting.push(run);
      void it.work();
    },
    put: async (...request) => {
      if (it.lost) {
        throw "later";
      }
      const saved = remote.put(...request);
      await it.answers;
      if (it.cutOff) {
        throw "later";
      }
      return saved;
    },
    remove: async (...request) => remote.remove(...request),
    failure: (error) => error,
    conversation: (_spaceId, id) => it.conversations[id] ?? "gone",
    attached: () => it.attached,
  });
  remote.devices.add(it);
  return it;
}

function world(...options) {
  const time = clock();
  const remote = server(time);
  return { time, remote, devices: options.map((option) => device(time, remote, option)) };
}

test("what is typed is on the device at once and on the server two seconds after the last key", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.sync.change(SPOT, words("H"));
  assert.equal(laptop.storage.get("c1").text, "H");
  await time.pass(DRAFT_SAVE_DELAY_MS - 1);
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS - 1);
  assert.deepEqual(remote.requests, []);
  await time.pass(1);
  assert.deepEqual(remote.requests, [["put", "c1", "Hallo"]]);
  assert.equal(phone.text(), "Hallo", "the other device has it");
  assert.equal(phone.sync.draft(SPOT), phone.sync.draft(SPOT), "the same object as long as nothing changes");
  assert.deepEqual(laptop.storage.get("c1"), {
    ...words("Hallo"),
    spaceId: "s1",
    version: "v1",
    changedAt: START + DRAFT_SAVE_DELAY_MS - 1,
    saved: true,
    files: 0,
    ownFiles: false,
  });

  // The other device goes on, and the first one takes it over.
  phone.sync.change(SPOT, words("Hallo du"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(laptop.text(), "Hallo du");
  assert.equal(laptop.storage.get("c1").version, "v2");
});

test("a composer that loses focus or closes, and a page that goes, save at once", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  const composer = laptop.sync.open(SPOT);
  composer.focus(true);
  laptop.sync.change(SPOT, words("eins"));
  composer.focus(false);
  await time.settle();
  assert.equal(remote.drafts.get("c1").text, "eins");
  laptop.sync.change(SPOT, words("zwei"));
  composer.close();
  await time.settle();
  assert.equal(remote.drafts.get("c1").text, "zwei");
  laptop.sync.change(SPOT, words("drei"));
  laptop.sync.flush();
  await time.settle();
  assert.equal(remote.drafts.get("c1").text, "drei");
});

test("the last change wins, and a composer is not overwritten while somebody types in it", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.sync.open(SPOT).focus(true);
  const composer = phone.sync.open(SPOT);
  composer.focus(true);
  laptop.sync.change(SPOT, words("vom Laptop"));
  await time.pass(1000);
  phone.sync.change(SPOT, words("vom Telefon"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(remote.drafts.get("c1").text, "vom Telefon");
  assert.equal(laptop.text(), "vom Laptop", "still being written");
  assert.equal(phone.text(), "vom Telefon");

  // Half a minute after the last key the other change is there, without anything else happening.
  await time.pass(DRAFT_GUARD_MS - 1000 - DRAFT_SAVE_DELAY_MS - 1);
  assert.equal(laptop.text(), "vom Laptop");
  await time.pass(1);
  assert.equal(laptop.text(), "vom Telefon");
  assert.deepEqual(
    remote.requests.map(([, , text]) => text),
    ["vom Laptop", "vom Telefon"],
  );

  // Whoever leaves the composer sees it at once.
  phone.sync.change(SPOT, words("vom Telefon, mehr"));
  await time.pass(500);
  laptop.sync.change(SPOT, words("wieder vom Laptop"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(phone.text(), "vom Telefon, mehr");
  composer.focus(false);
  assert.equal(phone.text(), "wieder vom Laptop");
});

test("a change made without a connection waits on the device, and an older one gives way", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  phone.held = true;
  phone.sync.change(SPOT, words("unterwegs"));
  await time.pass(60_000);
  assert.equal(remote.drafts.size, 0);
  assert.equal(phone.storage.get("c1").saved, false);
  phone.held = false;
  await phone.work();
  await time.settle();
  assert.equal(laptop.text(), "unterwegs");

  phone.held = true;
  phone.sync.change(SPOT, words("im Tunnel"));
  await time.pass(60_000);
  laptop.sync.change(SPOT, words("am Schreibtisch"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  phone.held = false;
  await phone.work();
  await time.settle();
  assert.equal(remote.drafts.get("c1").text, "am Schreibtisch", "the later change stays");
  assert.equal(phone.text(), "am Schreibtisch");
});

test("a request that failed is tried again later, not in a loop", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  remote.failing = "later";
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS + DRAFT_RETRY_MS - 1);
  assert.equal(remote.requests.length, 1);
  remote.failing = null;
  await time.pass(1);
  assert.equal(remote.drafts.get("c1").text, "Hallo");
  assert.equal(laptop.storage.get("c1").saved, true);
});

test("a list that could not be loaded is asked for again, and what was typed meanwhile is saved", async () => {
  const { time, remote, devices } = world({ loaded: false });
  const [laptop] = devices;
  laptop.loads = false;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS + 2 * DRAFT_RETRY_MS);
  assert.deepEqual(remote.requests, []);
  laptop.loads = true;
  await time.pass(DRAFT_RETRY_MS);
  assert.equal(remote.drafts.get("c1").text, "Hallo");
});

test("what the server refuses stays on the device until it changes", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  remote.failing = "refused";
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS + 2 * DRAFT_RETRY_MS);
  laptop.sync.flush();
  laptop.reload();
  await time.settle();
  assert.equal(remote.requests.length, 1);
  assert.equal(laptop.sync.shown("s1")[0].onlyHere, "refused");
  remote.failing = null;
  laptop.sync.change(SPOT, words("Hallo du"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(remote.drafts.get("c1").text, "Hallo du");
  assert.equal(laptop.sync.shown("s1")[0].onlyHere, null);
});

test("an emptied composer deletes the draft, and one that the server never heard of asks nothing", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.sync.change(SPOT, words("doch nicht"));
  laptop.sync.change(SPOT, words(""));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.deepEqual(remote.requests, []);
  assert.equal(laptop.storage.size, 0);

  laptop.sync.change(SPOT, words("doch"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  phone.sync.change(SPOT, words(""));
  assert.deepEqual(phone.sync.shown("s1"), []);
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(remote.drafts.size, 0);
  assert.equal(laptop.text(), "");
  assert.equal(laptop.storage.size, 0);
  assert.equal(phone.storage.size, 0);
});

test("a message takes the draft along, and what is written next starts anew", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.held = true;
  laptop.sync.take(SPOT);
  laptop.message(SPOT);
  assert.equal(laptop.text(), "", "the field is empty at once");
  assert.equal(laptop.sync.places("s1"), "");
  laptop.sync.change(SPOT, words("Und noch"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.held = false;
  await laptop.work();
  await time.settle();
  assert.equal(laptop.text(), "Und noch");
  assert.equal(remote.drafts.get("c1").text, "Und noch");
  assert.equal(phone.text(), "Und noch");
});

test("saving that waits behind a message does not bring back what the message says", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  laptop.held = true;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  // Saving is in line already; the message goes behind it, and something new is typed before either goes out.
  laptop.sync.take(SPOT);
  laptop.message(SPOT);
  laptop.sync.change(SPOT, words("Neu"));
  laptop.held = false;
  await laptop.work();
  await time.settle();
  assert.deepEqual(remote.requests, [], "the new text waits for its own turn");
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.deepEqual(remote.requests, [["put", "c1", "Neu"]]);
  assert.equal(laptop.text(), "Neu");
});

test("a message sent while its draft is being saved deletes it all the same", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  laptop.sync.flush();
  // The request is on its way.
  laptop.sync.take(SPOT);
  laptop.message(SPOT);
  await time.settle();
  assert.deepEqual(remote.requests, [["put", "c1", "Hallo"]]);
  assert.equal(remote.drafts.size, 0);
  assert.equal(laptop.text(), "");
  assert.deepEqual(laptop.sync.shown("s1"), []);
});

test("a failed message leaves the draft on the server; the composer shows it as sent", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.sync.take(SPOT);
  laptop.message(SPOT, false);
  await time.settle();
  assert.equal(laptop.text(), "", "the text stands in the history");
  assert.deepEqual(laptop.sync.shown("s1"), []);
  assert.equal(phone.text(), "Hallo", "nothing is lost for the other device");

  // Trying again takes it along.
  assert.equal(laptop.sync.retake(SPOT), true);
  laptop.message(SPOT);
  await time.settle();
  assert.equal(remote.drafts.size, 0);

  // Unless something new was begun there.
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.sync.take(SPOT);
  laptop.message(SPOT, false);
  await time.settle();
  laptop.sync.change(SPOT, words("Etwas anderes"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(remote.drafts.get("c1").text, "Etwas anderes");
  assert.equal(laptop.sync.retake(SPOT), false);
  laptop.message(SPOT, true, true);
  await time.settle();
  assert.equal(remote.drafts.get("c1").text, "Etwas anderes");
  assert.equal(laptop.text(), "Etwas anderes");
});

test("a failed message does not hide what another device wrote in the meantime", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.held = true;
  laptop.sync.take(SPOT);
  laptop.message(SPOT, false);
  phone.sync.change(SPOT, words("Hallo, vom Telefon"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.reload();
  assert.equal(laptop.text(), "", "the message may still arrive, and take the draft along");
  laptop.held = false;
  await laptop.work();
  await time.settle();
  assert.equal(laptop.text(), "Hallo, vom Telefon");
  // Trying again leaves it, and giving the message up as well.
  assert.equal(laptop.sync.retake(SPOT), false);
  laptop.sync.discard(SPOT);
  await time.settle();
  assert.equal(remote.drafts.get("c1").text, "Hallo, vom Telefon");
});

test("the text of a failed message, written once more, is a draft again", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.sync.take(SPOT);
  laptop.message(SPOT, false);
  await time.settle();
  const composer = laptop.sync.open(SPOT);
  composer.focus(true);
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS + DRAFT_GUARD_MS);
  composer.focus(false);
  laptop.reload();
  assert.equal(laptop.text(), "Hallo");
  assert.equal(laptop.sync.shown("s1").length, 1);
  assert.equal(phone.text(), "Hallo");
  assert.equal(remote.drafts.size, 1);
});

test("a draft whose saving was never answered goes with its message as well", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  // The server saves it, and the connection drops before it can say so. The message fails as well.
  const { put } = remote;
  remote.put = (...request) => {
    put(...request);
    throw "later";
  };
  remote.devices.clear();
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.sync.take(SPOT);
  laptop.message(SPOT, false);
  await time.settle();
  laptop.reload();
  assert.equal(laptop.text(), "", "the text stands in the history");
  assert.deepEqual(laptop.sync.shown("s1"), []);
  assert.equal(laptop.sync.retake(SPOT), true);
  laptop.message(SPOT, false);
  await time.settle();
  laptop.sync.discard(SPOT);
  await time.settle();
  assert.equal(remote.drafts.size, 0);
});

test("giving up a failed message deletes what the server still holds of it", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.sync.take(SPOT);
  laptop.message(SPOT, false);
  await time.settle();
  laptop.sync.discard(SPOT);
  await time.settle();
  assert.equal(remote.drafts.size, 0);
  assert.equal(laptop.storage.size, 0);
});

test("a deleted draft is gone at once, also without a connection", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  phone.held = true;
  phone.sync.erase(SPOT);
  assert.deepEqual(phone.sync.shown("s1"), []);
  assert.equal(phone.text(), "");
  phone.reload();
  assert.deepEqual(phone.sync.shown("s1"), []);
  phone.held = false;
  await phone.work();
  await time.settle();
  assert.equal(remote.drafts.size, 0);
  assert.equal(laptop.text(), "");
  assert.equal(phone.storage.size, 0);
});

test("a draft deleted before the list is there is deleted once it is", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  const reloaded = device(time, remote, { stored: laptop.storage, loaded: false });
  reloaded.sync.erase(SPOT);
  assert.equal(reloaded.text(), "");
  await time.settle();
  assert.equal(remote.drafts.size, 0);
  assert.equal(reloaded.storage.size, 0);
});

test("files stay on their device, and the others learn how many wait", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.attached = 1;
  laptop.sync.filesChanged(SPOT, 1);
  assert.equal(laptop.storage.size, 0, "files without a text are no draft");
  laptop.sync.change(SPOT, words("mit Bild"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(remote.drafts.get("c1").fileCount, 1);
  assert.equal(laptop.sync.filesElsewhere(SPOT), 0);
  assert.equal(phone.sync.filesElsewhere(SPOT), 1);
  assert.equal(phone.sync.shown("s1")[0].filesElsewhere, 1);

  // Whoever goes on elsewhere keeps the note.
  phone.sync.change(SPOT, words("mit einem Bild"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(remote.drafts.get("c1").fileCount, 1);
  assert.equal(laptop.text(), "mit einem Bild");
  assert.equal(laptop.sync.filesElsewhere(SPOT), 0, "they are here");

  // A reload of the page loses them.
  const reloaded = device(time, remote, { stored: laptop.storage });
  remote.devices.delete(laptop);
  reloaded.sync.filesChanged(SPOT, 0);
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(remote.drafts.get("c1").fileCount, 0);
  assert.equal(phone.sync.filesElsewhere(SPOT), 0);
});

test("files that come or go make no older text the last change", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.attached = 1;
  laptop.sync.change(SPOT, words("alt, mit Bild"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  remote.devices.delete(laptop);
  phone.sync.change(SPOT, words("neu"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  remote.requests.length = 0;

  // The page of the first device is loaded again: its file is lost, and the list comes after the composer.
  const reloaded = device(time, remote, { stored: laptop.storage, loaded: false });
  reloaded.sync.filesChanged(SPOT, 0);
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.deepEqual(remote.requests, [], "what the server has is not known yet");
  reloaded.reload();
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.deepEqual(remote.requests, []);
  assert.equal(remote.drafts.get("c1").text, "neu");
  assert.equal(reloaded.text(), "neu");

  // Nor does a file bring back a text that has been sent elsewhere.
  const later = device(time, remote, { stored: laptop.storage, loaded: false });
  remote.gone(SPOT);
  later.sync.filesChanged(SPOT, 0);
  later.reload();
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(remote.drafts.size, 0);
  assert.equal(later.text(), "");
});

test("a file attached without a connection brings back no text that was sent in the meantime", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  // The laptop hears nothing and sends nothing.
  remote.devices.delete(laptop);
  laptop.held = true;
  laptop.attached = 1;
  laptop.sync.filesChanged(SPOT, 1);
  await time.pass(DRAFT_SAVE_DELAY_MS);
  phone.sync.take(SPOT);
  phone.message(SPOT);
  await time.settle();
  // The browser is online again before the list has been loaded anew.
  laptop.held = false;
  laptop.sync.flush();
  await laptop.work();
  await time.settle();
  assert.equal(remote.drafts.size, 0);
  assert.equal(laptop.text(), "");
});

test("a file attached to a draft of another device is counted, and the text keeps its time", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  phone.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  const { changedAt } = remote.drafts.get("c1");
  await time.pass(60_000);
  laptop.attached = 2;
  laptop.sync.filesChanged(SPOT, 2);
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(remote.drafts.get("c1").fileCount, 2);
  assert.equal(remote.drafts.get("c1").changedAt, changedAt);
  assert.equal(phone.sync.filesElsewhere(SPOT), 2);
  assert.equal(laptop.sync.filesElsewhere(SPOT), 0);
  await time.pass(DRAFT_RETRY_MS);
  assert.equal(remote.requests.length, 2, "it is told once");
});

test("beyond the limit a draft stays on the device until there is room", async () => {
  const { time, remote, devices } = world({ loaded: false });
  const [laptop] = devices;
  for (let index = 0; index < LIMITS.draftsPerMember; index += 1) {
    const spot = { spaceId: "s1", conversationId: `x${index}`, threadRootId: null };
    remote.put(spot, { text: "x", mentions: [], fileCount: 0 }, { ageMs: 0 });
  }
  remote.requests.length = 0;
  laptop.reload();
  laptop.sync.change(SPOT, words("einer zu viel"));
  await time.pass(DRAFT_SAVE_DELAY_MS + DRAFT_RETRY_MS);
  assert.deepEqual(remote.requests, [], "the device knows that it cannot be saved");
  const shown = laptop.sync.shown("s1");
  assert.equal(shown.length, LIMITS.draftsPerMember + 1);
  assert.equal(shown[0].draft.text, "einer zu viel");
  assert.equal(shown[0].onlyHere, "limit");

  laptop.sync.erase({ spaceId: "s1", conversationId: "x0", threadRootId: null });
  await time.settle();
  laptop.reload();
  await time.settle();
  assert.equal(remote.drafts.get("c1").text, "einer zu viel");
  assert.equal(laptop.sync.shown("s1")[0].onlyHere, null);
});

test("a limit that another device reached first is learned from the server", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  remote.devices.clear();
  for (let index = 0; index < LIMITS.draftsPerMember; index += 1) {
    const spot = { spaceId: "s1", conversationId: `x${index}`, threadRootId: null };
    remote.put(spot, { text: "x", mentions: [], fileCount: 0 }, { ageMs: 0 });
  }
  remote.requests.length = 0;
  laptop.sync.change(SPOT, words("einer zu viel"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(laptop.sync.shown("s1")[0].onlyHere, "limit");
  await time.pass(3 * DRAFT_RETRY_MS);
  assert.equal(remote.requests.length, 1);
});

test("a text that is too long for a message and one in an archived channel wait on the device", async () => {
  const { time, remote, devices } = world({ conversations: { c2: "archived" } });
  const [laptop] = devices;
  laptop.sync.change(SPOT, words("x".repeat(LIMITS.messageLength + 1)));
  laptop.sync.change({ ...SPOT, conversationId: "c2" }, words("zu spät"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.deepEqual(remote.requests, []);
  assert.deepEqual(
    laptop.sync.shown("s1").map((entry) => entry.onlyHere),
    ["refused", "refused"],
  );
  laptop.sync.change(SPOT, words("x".repeat(LIMITS.messageLength)));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(remote.requests.length, 1);
});

test("what was refused in an archived channel goes out once the channel is open again", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  // The device does not know yet that somebody has archived it.
  remote.failing = "refused";
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.conversations.c1 = "archived";
  laptop.sync.conversationsChanged("s1");
  await time.settle();
  assert.equal(remote.requests.length, 1);
  remote.failing = null;
  laptop.conversations.c1 = "open";
  laptop.sync.conversationsChanged("s1");
  await time.settle();
  assert.equal(remote.drafts.get("c1").text, "Hallo");
});

test("what was refused while the Space was suspended goes out once the Space is open again", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  remote.failing = "refused";
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.sync.spacesChanged(["s1"], ["s1"]);
  await time.settle();
  assert.equal(remote.requests.length, 1);
  assert.equal(laptop.storage.get("c1").text, "Hallo");
  remote.failing = null;
  laptop.sync.spacesChanged(["s1"], []);
  await time.settle();
  assert.equal(remote.drafts.get("c1").text, "Hallo");
  assert.equal(remote.requests.length, 2);
  // What is refused for another reason waits for a change, whatever happens to other Spaces.
  remote.failing = "refused";
  laptop.sync.change(SPOT, words("Hallo zusammen"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.sync.spacesChanged(["s1", "s2"], ["s2"]);
  laptop.sync.spacesChanged(["s1", "s2"], []);
  await time.settle();
  assert.equal(remote.requests.length, 3);
});

test("the sidebar counts what waits in composers that are not open", async () => {
  const { time, devices } = world({});
  const [laptop] = devices;
  const composer = laptop.sync.open(SPOT);
  let told = 0;
  laptop.sync.subscribe(() => {
    told += 1;
  });
  laptop.sync.change(SPOT, words("Hallo"));
  laptop.sync.change(THREAD, words("Antwort"));
  assert.ok(told > 0);
  assert.equal(laptop.sync.places("s1"), "c1:n1");
  assert.equal(laptop.sync.places("s2"), "");
  composer.close();
  assert.equal(laptop.sync.places("s1"), "c1,c1:n1");
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(laptop.sync.places("s1"), "c1,c1:n1");
  assert.deepEqual(
    laptop.sync.shown("s1").map(({ key, conversationId, threadRootId }) => [key, conversationId, threadRootId]),
    [
      ["c1", "c1", null],
      ["c1:n1", "c1", "n1"],
    ],
  );
});

test("a conversation or a Space the person left keeps no draft on the device", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  laptop.held = true;
  laptop.sync.change(SPOT, words("Hallo"));
  laptop.sync.change({ ...SPOT, conversationId: "c2" }, words("Hallo"));
  const composer = laptop.sync.open(SPOT);
  laptop.conversations = { c2: "open" };
  laptop.sync.conversationsChanged("s1");
  assert.deepEqual([...laptop.storage.keys()], ["c1", "c2"], "nothing goes from under an open composer");
  composer.close();
  laptop.sync.conversationsChanged("s1");
  assert.deepEqual([...laptop.storage.keys()], ["c2"]);
  laptop.sync.spacesChanged(["s2"]);
  assert.equal(laptop.storage.size, 0);
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.deepEqual(remote.requests, []);
});

test("what an older version left on the device goes to the server once", async () => {
  const time = clock();
  const remote = server(time);
  const old = (text) => ({
    ...words(text),
    spaceId: null,
    version: null,
    changedAt: 0,
    saved: false,
    files: 0,
    ownFiles: false,
  });
  remote.put({ ...SPOT, conversationId: "c2" }, { text: "schon da", mentions: [], fileCount: 0 }, { ageMs: 0 });
  remote.requests.length = 0;
  const stored = new Map([
    ["c1", old("von früher")],
    ["c2", old("auch von früher")],
    ["c9", old("in einem anderen Space")],
  ]);
  const laptop = device(time, remote, { stored, loaded: false });
  assert.equal(laptop.text(), "von früher", "the composer has it before anything is loaded");
  laptop.sync.flush();
  laptop.sync.conversationsChanged("s1");
  await time.settle();
  assert.deepEqual(remote.requests, []);
  laptop.reload();
  await time.settle();
  assert.deepEqual(remote.requests, [["put", "c1", "von früher"]]);
  assert.equal(laptop.text({ ...SPOT, conversationId: "c2" }), "schon da", "what a new version wrote is later");
  assert.equal(laptop.sync.unplaced(), true);
  assert.equal(laptop.storage.get("c9").spaceId, null);
  // Its Space is found among the conversations of a Space that nobody shows.
  laptop.sync.place("s1", new Set(["c8", "c9"]));
  await time.settle();
  assert.deepEqual(remote.requests.at(-1), ["put", "c9", "in einem anderen Space"]);
  assert.equal(laptop.sync.unplaced(), false);
});

test("what no Space has a conversation for goes from the device", async () => {
  const time = clock();
  const remote = server(time);
  const old = { ...words("verlassen"), spaceId: null, version: null, changedAt: 0, saved: false, files: 0 };
  const laptop = device(time, remote, { stored: new Map([["c9", { ...old, ownFiles: false }]]) });
  laptop.sync.change(SPOT, words("Hallo"));
  assert.equal(laptop.sync.unplaced(), true);
  laptop.sync.dropUnplaced();
  assert.equal(laptop.sync.unplaced(), false);
  assert.deepEqual([...laptop.storage.keys()], ["c1"]);
});

test("another tab leaves the saving to the one in which somebody types", async () => {
  const { time, remote, devices } = world({}, {});
  const [tab, other] = devices;
  tab.sync.open(SPOT).focus(true);
  other.sync.open(SPOT);
  const typed = (text) => {
    tab.sync.change(SPOT, words(text));
    other.sync.storedElsewhere("c1", tab.storage.get("c1"));
    // Something else of the Space changes all the time.
    other.sync.savedChanged("s1");
  };
  for (const text of ["H", "Ha", "Hal", "Hall", "Hallo"]) {
    typed(text);
    await time.pass(1000);
  }
  assert.deepEqual(remote.requests, []);
  assert.equal(other.text(), "Hallo");
  await time.pass(DRAFT_SAVE_DELAY_MS);
  other.sync.storedElsewhere("c1", tab.storage.get("c1"));
  await time.pass(2 * DRAFT_RETRY_MS);
  assert.deepEqual(remote.requests, [["put", "c1", "Hallo"]]);

  // A tab that is closed before it has saved leaves that to the other one.
  tab.held = true;
  typed("Hallo du");
  await time.pass(DRAFT_RETRY_MS);
  assert.equal(remote.drafts.get("c1").text, "Hallo du");
});

test("another tab of the browser follows, except where somebody types", async () => {
  const { time, devices } = world({});
  const [tab] = devices;
  const composer = tab.sync.open(SPOT);
  const entry = { ...words("aus dem anderen Tab"), spaceId: "s1", version: null, changedAt: START, saved: false };
  tab.sync.storedElsewhere("c1", { ...entry, files: 0, ownFiles: false });
  assert.equal(tab.text(), "aus dem anderen Tab");
  assert.equal(tab.storage.size, 0, "the other tab keeps it");
  tab.sync.storedElsewhere("c1", null);
  assert.equal(tab.text(), "");
  composer.focus(true);
  tab.sync.change(SPOT, words("hier"));
  tab.sync.storedElsewhere("c1", { ...entry, files: 0, ownFiles: false });
  assert.equal(tab.text(), "hier");
  await time.pass(0);
});

test("a tab whose list is older than what another one has saved does not put the old text back", async () => {
  const { time, remote, devices } = world({}, {});
  const [tab, other] = devices;
  tab.sync.change(SPOT, words("alt"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  other.sync.storedElsewhere("c1", tab.storage.get("c1"));
  remote.devices.delete(other);
  tab.sync.change(SPOT, words("neu"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  other.sync.storedElsewhere("c1", tab.storage.get("c1"));
  other.sync.conversationsChanged("s1");
  assert.equal(other.text(), "neu");
  assert.equal(other.storage.get("c1")?.text, undefined, "nor in the storage they share");
  // Its list follows, and with it later changes.
  await time.settle();
  assert.equal(other.text(), "neu");
  tab.sync.change(SPOT, words("noch neuer"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  other.reload();
  assert.equal(other.text(), "noch neuer");
});

test("a composer that holds what is on its way is not overwritten", async () => {
  const { time, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.sync.change(SPOT, words("/befehl"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  const composer = laptop.sync.open(SPOT);
  composer.lock(true);
  phone.sync.change(SPOT, words("anders"));
  await time.pass(DRAFT_SAVE_DELAY_MS + DRAFT_GUARD_MS);
  assert.equal(laptop.text(), "/befehl");
  composer.lock(false);
  assert.equal(laptop.text(), "anders");
});

test("signing out waits for what can be saved and says what is left", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  assert.deepEqual(await laptop.sync.settle(5000), { texts: 0, deletions: 0 });
  laptop.sync.change(SPOT, words("Hallo"));
  assert.deepEqual(await laptop.sync.settle(5000), { texts: 0, deletions: 0 });
  assert.equal(remote.drafts.get("c1").text, "Hallo");

  // Without a connection the time runs out.
  laptop.held = true;
  laptop.sync.change(SPOT, words("Hallo du"));
  const settled = laptop.sync.settle(5000);
  await time.pass(5000);
  assert.deepEqual(await settled, { texts: 1, deletions: 0 });

  // Where the server refuses, nobody waits.
  laptop.held = false;
  await laptop.work();
  await time.settle();
  remote.failing = "later";
  laptop.sync.change(SPOT, words("Hallo ihr"));
  assert.deepEqual(await laptop.sync.settle(5000), { texts: 1, deletions: 0 });
});

test("signing out says which deletions the server does not know of", async () => {
  const { remote, devices } = world({});
  const [laptop] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  laptop.sync.change(THREAD, words("Ja"));
  assert.deepEqual(await laptop.sync.settle(5000), { texts: 0, deletions: 0 });

  // One is deleted, the other one emptied: both would be back after the next sign-in.
  remote.failing = "later";
  laptop.sync.erase(SPOT);
  laptop.sync.change(THREAD, words(""));
  assert.deepEqual(await laptop.sync.settle(5000), { texts: 0, deletions: 2 });
  laptop.sync.change(THREAD, words("Doch"));
  assert.deepEqual(await laptop.sync.settle(5000), { texts: 1, deletions: 1 });

  // What the server never heard of is simply gone.
  const elsewhere = { ...SPOT, conversationId: "c2" };
  laptop.sync.change(elsewhere, words("Hm"));
  laptop.sync.erase(elsewhere);
  assert.deepEqual(await laptop.sync.settle(5000), { texts: 1, deletions: 1 });

  remote.failing = null;
  assert.deepEqual(await laptop.sync.settle(5000), { texts: 0, deletions: 0 });
  assert.deepEqual(
    [...remote.drafts.values()].map((draft) => draft.text),
    ["Doch"],
  );
});

test("a deletion the server refuses is not repeated without an end", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  remote.failing = "refused";
  remote.requests.length = 0;
  laptop.sync.erase(SPOT);
  await time.pass(10 * DRAFT_RETRY_MS);
  assert.equal(remote.requests.length, 1);
  // Nobody waits for it when signing out, and it is no secret that the draft may be back.
  assert.deepEqual(await laptop.sync.settle(5000), { texts: 0, deletions: 1 });
  assert.equal(remote.requests.length, 1);

  remote.failing = null;
  laptop.sync.change(SPOT, words("Hallo du"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(remote.drafts.get("c1").text, "Hallo du");
});

test("a deletion reaches the server where the answer to the save was lost", async () => {
  for (const emptiedWhileSaving of [false, true]) {
    const { time, remote, devices } = world({});
    const [laptop] = devices;
    laptop.cutOff = true;
    let answer = () => {};
    if (emptiedWhileSaving) {
      laptop.answers = new Promise((resolve) => {
        answer = resolve;
      });
    }
    laptop.sync.change(SPOT, words("Hallo"));
    await time.pass(DRAFT_SAVE_DELAY_MS);
    laptop.sync.change(SPOT, words(""));
    answer();
    await time.settle();
    assert.equal(remote.drafts.get("c1").text, "Hallo");
    laptop.cutOff = false;
    assert.deepEqual(await laptop.sync.settle(5000), { texts: 0, deletions: 0 });
    assert.equal(remote.drafts.size, 0);
    assert.equal(laptop.text(), "");
  }
});

test("emptying a text the server never had leaves what another device wrote", async () => {
  for (const reloaded of [false, true]) {
    const { time, remote, devices } = world({}, {});
    const [laptop, phone] = devices;
    laptop.cutOff = true;
    laptop.lost = true;
    laptop.sync.change(SPOT, words("Ha"));
    await time.pass(DRAFT_SAVE_DELAY_MS);
    phone.sync.change(SPOT, words("Wichtig"));
    await time.pass(DRAFT_SAVE_DELAY_MS);
    laptop.cutOff = false;
    laptop.lost = false;
    if (reloaded) {
      laptop.list = remote.list();
    }
    laptop.sync.change(SPOT, words(""));
    assert.deepEqual(await laptop.sync.settle(5000), { texts: 0, deletions: 0 });
    assert.equal(remote.drafts.get("c1").text, "Wichtig");
    await time.pass(DRAFT_GUARD_MS);
    assert.equal(laptop.text(), "Wichtig");
    assert.equal(phone.text(), "Wichtig");
  }
});

test("a save that arrived late and without an answer does not win over what came after it", async () => {
  for (const next of ["", "Hallo du"]) {
    const { time, remote, devices } = world({});
    const [laptop] = devices;
    laptop.cutOff = true;
    laptop.sync.change(SPOT, words("Hallo"));
    await time.pass(DRAFT_SAVE_DELAY_MS);
    laptop.sync.change(SPOT, words(next));
    // It took so long that the server counts it as the later change.
    const stored = remote.drafts.get("c1");
    remote.drafts.set("c1", { ...stored, changedAt: new Date(time.now() + 10_000).toISOString() });
    laptop.cutOff = false;
    await laptop.sync.settle(5000);
    assert.equal(remote.drafts.get("c1")?.text ?? "", next);
    assert.equal(laptop.text(), next);
  }
});

test("spaces alone are no draft: nothing is asked or sent for them", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  laptop.cutOff = true;
  laptop.sync.change(SPOT, words("  "));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.deepEqual(await laptop.sync.settle(5000), { texts: 0, deletions: 0 });
  assert.deepEqual(remote.requests, []);
});

test("another tab does not give up a deletion whose save got no answer", async () => {
  const { time, remote, devices } = world({}, {});
  const [tab, other] = devices;
  tab.cutOff = true;
  tab.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  tab.sync.change(SPOT, words(""));
  // The other tab learns of it through the storage, and its list has not heard of the draft either.
  other.list = [];
  other.cutOff = true;
  other.sync.storedElsewhere("c1", tab.storage.get("c1"));
  await time.pass(2 * DRAFT_RETRY_MS);
  assert.deepEqual(await other.sync.settle(5000), { texts: 0, deletions: 1 });
  other.cutOff = false;
  await time.pass(DRAFT_RETRY_MS);
  assert.equal(remote.drafts.size, 0);
});

test("giving up a message deletes the draft whose save got no answer", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  laptop.cutOff = true;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  laptop.sync.take(SPOT);
  laptop.message(SPOT, false);
  await time.settle();
  laptop.cutOff = false;
  laptop.sync.discard(SPOT);
  await time.settle();
  assert.equal(remote.drafts.size, 0);
  assert.equal(laptop.text(), "");
});

test("signing out does not ask about a deletion that has nothing left to delete", async () => {
  const { time, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  const composer = laptop.sync.open(SPOT);
  composer.focus(true);
  laptop.sync.change(SPOT, words("Hallo du"));
  phone.sync.erase(SPOT);
  await time.settle();
  laptop.held = true;
  laptop.sync.change(SPOT, words(""));
  assert.deepEqual(await laptop.sync.settle(5000), { texts: 0, deletions: 0 });
});

test("a draft goes with its thread; what is typed there afterwards stays on the device", async () => {
  const { time, remote, devices } = world({}, {});
  const [laptop, phone] = devices;
  laptop.sync.change(SPOT, words("im Channel"));
  laptop.sync.change(THREAD, words("eine Antwort"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  const composer = phone.sync.open(THREAD);
  composer.focus(true);
  phone.sync.change(THREAD, words("eine Antwort, noch"));
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(laptop.text(THREAD), "eine Antwort, noch");

  // Retention has removed the message the thread begins with (specification 3.35), and the server takes no reply.
  remote.gone(THREAD);
  remote.failing = "refused";
  await time.settle();
  assert.equal(laptop.text(THREAD), "");
  assert.equal(laptop.text(), "im Channel");
  assert.equal(phone.text(THREAD), "eine Antwort, noch", "still being written");
  phone.sync.change(THREAD, words("eine Antwort, noch da"));
  composer.close();
  await time.pass(DRAFT_GUARD_MS + 2 * DRAFT_RETRY_MS);
  assert.deepEqual(
    phone.sync.shown("s1").map((entry) => [entry.key, entry.draft.text, entry.onlyHere]),
    [
      [placeKey(THREAD), "eine Antwort, noch da", "refused"],
      [placeKey(SPOT), "im Channel", null],
    ],
  );
  assert.deepEqual(
    laptop.sync.shown("s1").map((entry) => entry.key),
    [placeKey(SPOT)],
  );
});

test("a composer that closes because its conversation is gone leaves no draft behind", async () => {
  const { time, devices } = world({});
  const [laptop] = devices;
  const composer = laptop.sync.open(SPOT);
  composer.focus(true);
  laptop.sync.change(SPOT, words("Hallo"));
  delete laptop.conversations.c1;
  laptop.sync.conversationsChanged("s1");
  assert.equal(laptop.text(), "Hallo");
  composer.close();
  await time.pass(DRAFT_SAVE_DELAY_MS);
  assert.equal(laptop.text(), "");
  assert.deepEqual(await laptop.sync.settle(5000), { texts: 0, deletions: 0 });
});

test("after the end of the session nothing is written or sent any more", async () => {
  const { time, remote, devices } = world({});
  const [laptop] = devices;
  laptop.sync.change(SPOT, words("Hallo"));
  laptop.sync.stop();
  laptop.storage.clear();
  laptop.sync.change(SPOT, words("Hallo du"));
  laptop.sync.flush();
  await time.pass(DRAFT_SAVE_DELAY_MS + DRAFT_GUARD_MS);
  assert.deepEqual(remote.requests, []);
  assert.equal(laptop.storage.size, 0);
});
