import assert from "node:assert/strict";
import test from "node:test";
import {
  idlePace,
  isWorkerGo,
  keyBytes,
  NOTIFICATION_LEVELS,
  notificationOptions,
  offered,
  parseWorkerRequest,
  pushStep,
  sameKey,
  showsNotification,
  taken,
  wantsPush,
} from "../../src/lib/notifications.ts";

test("the levels go from loud to quiet", () => {
  assert.deepEqual(NOTIFICATION_LEVELS, ["all", "mentions", "muted"]);
});

test("a notification is shown only by a window that may, should and that nobody is sitting in front of", () => {
  assert.equal(showsNotification("granted", true, false), true);
  assert.equal(showsNotification("granted", true, true), false);
  assert.equal(showsNotification("granted", false, false), false);
  for (const access of ["default", "denied", "unsupported"]) {
    assert.equal(showsNotification(access, true, false), false);
  }
});

test("an open page shows at most one notification per interval, the newest", () => {
  // The first one starts at once.
  let step = offered(idlePace(), "n1");
  assert.equal(step.start, true);
  let turn = taken(step.pace);
  assert.equal(turn.item, "n1");
  assert.deepEqual(turn.pace, { waiting: null, busy: true });
  // What arrives while its interval runs waits; the newer one replaces the older one.
  step = offered(turn.pace, "n2");
  assert.equal(step.start, false);
  step = offered(step.pace, "n3");
  assert.equal(step.start, false);
  // After the interval the newest one comes, and its interval starts.
  turn = taken(step.pace);
  assert.equal(turn.item, "n3");
  assert.equal(turn.pace.busy, true);
  // If nothing is waiting after an interval, the pacing rests, and the next one starts at once again.
  turn = taken(turn.pace);
  assert.equal(turn.item, null);
  assert.deepEqual(turn.pace, idlePace());
  assert.equal(offered(turn.pace, "n4").start, true);
});

test("Web Push needs the browser's permission and the switch in the profile", () => {
  assert.equal(wantsPush("granted", true), true);
  assert.equal(wantsPush("granted", false), false);
  for (const access of ["default", "denied", "unsupported"]) {
    assert.equal(wantsPush(access, true), false);
  }
});

test("the server's key comes as base64url and becomes bytes", () => {
  assert.deepEqual([...keyBytes("BAECAw")], [4, 1, 2, 3]);
  // 0xfb 0xff 0xfe: base64url uses - and _ for these instead of + and /.
  assert.deepEqual([...keyBytes("-__-")], [0xfb, 0xff, 0xfe]);
  const point = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString("base64url");
  const bytes = keyBytes(point);
  assert.equal(bytes.length, 65);
  assert.equal(bytes[0], 4);
  assert.equal(bytes[64], 7);
});

test("what is not a key yields none", () => {
  for (const key of ["", "BAEC Aw", "BAEC+w", "BAEC/w", "BAECAw==", "A", "ö"]) {
    assert.equal(keyBytes(key), null, JSON.stringify(key));
  }
});

test("a subscription is valid only for the key it was registered with", () => {
  const key = new Uint8Array([4, 1, 2, 3]);
  assert.equal(sameKey(new Uint8Array([4, 1, 2, 3]).buffer, key), true);
  assert.equal(sameKey(new Uint8Array([4, 1, 2, 4]).buffer, key), false);
  assert.equal(sameKey(new Uint8Array([4, 1, 2]).buffer, key), false);
  assert.equal(sameKey(new Uint8Array([4, 1, 2, 3, 0]).buffer, key), false);
  assert.equal(sameKey(null, key), false);
  assert.equal(sameKey(undefined, key), false);
});

test("a notification replaces the one for the same message and carries what its click opens", () => {
  const notification = {
    spaceId: "s1",
    conversationId: "c1",
    messageId: "n1",
    kind: "mention",
    title: "Ada in #general",
    body: "Hallo zusammen",
    permalink: "https://app.example/s/space/c/c1/m/n1",
    createdAt: "2030-03-05T12:00:00Z",
  };
  assert.deepEqual(notificationOptions(notification), {
    body: "Hallo zusammen",
    tag: "n1",
    data: { spaceId: "s1", conversationId: "c1", messageId: "n1", url: "https://app.example/s/space/c/c1/m/n1" },
  });
});

test("from the service worker the page reads only the request to open a message", () => {
  const request = { type: "open", spaceId: "s1", conversationId: "c1", messageId: "n1" };
  assert.deepEqual(parseWorkerRequest({ ...request, url: "https://evil.example/" }), request);
  assert.equal(parseWorkerRequest({ ...request, type: "close" }), null);
  for (const field of ["spaceId", "conversationId", "messageId"]) {
    assert.equal(parseWorkerRequest({ ...request, [field]: undefined }), null);
    assert.equal(parseWorkerRequest({ ...request, [field]: "" }), null);
    assert.equal(parseWorkerRequest({ ...request, [field]: 5 }), null);
  }
  for (const data of [null, undefined, "open", 5, []]) {
    assert.equal(parseWorkerRequest(data), null);
  }
});

test("the page opens a message only on the service worker's go-ahead", () => {
  assert.equal(isWorkerGo({ type: "go" }), true);
  for (const data of [null, undefined, "go", {}, { type: "open" }, { able: true }]) {
    assert.equal(isWorkerGo(data), false);
  }
});

test("what a run of the Web Push subscription does follows from browser, wish and key", () => {
  const input = { supported: true, wanted: true, unknown: false, serverKey: "BKey" };
  assert.equal(pushStep(input), "join");
  // A browser that cannot do it does nothing, whatever else applies.
  assert.equal(pushStep({ ...input, supported: false }), "unsupported");
  assert.equal(pushStep({ ...input, supported: false, wanted: false }), "unsupported");
  // Whoever wants nothing unsubscribes: also without a key and while the server does not respond.
  for (const serverKey of ["BKey", null, undefined]) {
    assert.equal(pushStep({ ...input, wanted: false, serverKey }), "leave");
    assert.equal(pushStep({ ...input, wanted: false, unknown: true, serverKey }), "leave");
  }
  // The key could not be loaded, is still loading, or the environment has none.
  assert.equal(pushStep({ ...input, unknown: true, serverKey: undefined }), "failed");
  assert.equal(pushStep({ ...input, serverKey: undefined }), "wait");
  assert.equal(pushStep({ ...input, serverKey: null }), "unavailable");
});
