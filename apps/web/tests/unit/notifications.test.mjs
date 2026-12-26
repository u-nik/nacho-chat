import assert from "node:assert/strict";
import test from "node:test";
import {
  asksToShow,
  BADGE_KINDS,
  badgeCount,
  desktopNoticeText,
  desktopSwitches,
  isWorkerGo,
  isWorkerTaken,
  knownSwitches,
  NOTIFICATION_LEVELS,
  noticeSubject,
  parseWorkerRequest,
  parseWorkerVerdict,
  playsSound,
  pushStep,
  QUIET_VERDICT,
  sameKey,
  wantsPush,
} from "../../src/lib/notifications.ts";

const NOW = Date.UTC(2030, 2, 5, 12);

test("the levels go from loud to quiet", () => {
  assert.deepEqual(NOTIFICATION_LEVELS, ["all", "mentions", "muted"]);
});

test("the page asks the service worker to show a notification only where the browser may show one", () => {
  assert.equal(asksToShow("granted"), true);
  for (const access of ["default", "denied", "unsupported"]) {
    assert.equal(asksToShow(access), false);
  }
});

test("from the service worker the page reads only whether it showed the notification and the sound is due", () => {
  assert.deepEqual(parseWorkerVerdict({ shown: true, sound: true }), { shown: true, sound: true });
  assert.deepEqual(parseWorkerVerdict({ shown: true, sound: "yes" }), { shown: true, sound: false });
  assert.deepEqual(parseWorkerVerdict({ shown: true }), { shown: true, sound: false });
  // Without a notification there is no sound, whatever the worker says about it.
  for (const data of [null, undefined, "shown", 5, {}, { shown: false, sound: true }, { shown: "true", sound: true }]) {
    assert.deepEqual(parseWorkerVerdict(data), QUIET_VERDICT);
  }
});

test("a notification is told from another by its message, a reminder by its moment as well", () => {
  const event = { type: "notification.created", spaceId: "s", conversationId: "c", messageId: "n1", kind: "mention" };
  assert.deepEqual(noticeSubject(event), { messageId: "n1", kind: "mention" });
  const reminder = { kind: "reminder", createdAt: "2030-03-05T12:00:00Z" };
  assert.deepEqual(noticeSubject({ ...event, ...reminder }), { messageId: "n1", ...reminder });
});

test("the page recognizes the worker's confirmation that it took the notification, and only that", () => {
  assert.equal(isWorkerTaken({ type: "taken" }), true);
  for (const data of [null, undefined, "taken", { type: "go" }, { shown: true, sound: true }]) {
    assert.equal(isWorkerTaken(data), false);
  }
  // A confirmation is no verdict: nothing was shown yet.
  assert.deepEqual(parseWorkerVerdict({ type: "taken" }), QUIET_VERDICT);
});

test("the page plays the sound for what the worker showed at its request, if the person wants it and used the page", () => {
  const shown = { shown: true, sound: true };
  assert.equal(playsSound(shown, true), true);
  // A browser that does not say whether the page was used tries: it refuses on its own if not.
  assert.equal(playsSound(shown, undefined), true);
  // The browser would refuse in a page nobody has used yet.
  assert.equal(playsSound(shown, false), false);
  assert.equal(playsSound({ shown: true, sound: false }, true), false);
  assert.equal(playsSound(QUIET_VERDICT, true), false);
});

test("the desktop app goes by the switches as the server names them when it shows something", () => {
  const switches = { browser: true, sound: true };
  const known = { notifications: switches };
  assert.deepEqual(desktopSwitches({ data: { notifications: { browser: false, sound: true } } }, known, NOW), {
    browser: false,
    sound: true,
  });
  // A pod of an earlier release does not name the sound.
  assert.deepEqual(desktopSwitches({ data: { notifications: { browser: true } } }, known, NOW), {
    browser: true,
    sound: false,
  });
  // Without an answer, what the page knows; without that, nothing.
  assert.deepEqual(desktopSwitches({ failed: "other" }, known, NOW), switches);
  assert.deepEqual(desktopSwitches({ failed: "other" }, { notifications: { browser: true } }, NOW), {
    browser: true,
    sound: false,
  });
  assert.deepEqual(desktopSwitches({ failed: "other" }, undefined, NOW), { browser: false, sound: false });
  // The person has signed out somewhere else, and the page has not noticed yet.
  assert.deepEqual(desktopSwitches({ failed: "unauthenticated" }, known, NOW), { browser: false, sound: false });
});

test("during a quiet time every switch is off, as the server says it or, without an answer, as the page knows it", () => {
  const on = { browser: true, sound: true };
  const off = { browser: false, sound: false };
  const quiet = { until: null, reason: null, beginsAt: null, endedAt: null, notifyAnyway: false };
  const paused = (until) => ({ notifications: on, quietTime: { ...quiet, until, reason: "paused" } });
  const awake = { notifications: on, quietTime: quiet };
  const later = new Date(NOW + 60_000).toISOString();
  const before = new Date(NOW - 60_000).toISOString();
  assert.deepEqual(desktopSwitches({ data: paused(later) }, awake, NOW), off);
  assert.deepEqual(desktopSwitches({ data: awake }, paused(later), NOW), on, "the server knows better");
  // The clock of the device is ahead: the server says that the pause still runs.
  assert.deepEqual(desktopSwitches({ data: paused(before) }, awake, NOW), off);
  assert.deepEqual(desktopSwitches({ failed: "other" }, paused(later), NOW), off);
  assert.deepEqual(desktopSwitches({ failed: "other" }, paused(before), NOW), off, "nobody has said that it ended");
  assert.deepEqual(knownSwitches(paused(later), NOW), off);
  assert.deepEqual(knownSwitches(awake, NOW), on);
  assert.deepEqual(knownSwitches(undefined, NOW), off);
});

test("the desktop app shows nothing of a message that is gone, and that there is something without its text", () => {
  const text = { title: "Ada", body: "Hello", createdAt: new Date(NOW).toISOString() };
  assert.deepEqual(desktopNoticeText({ data: text }, undefined), { show: true, text });
  assert.deepEqual(desktopNoticeText({ failed: "not_found" }, undefined), { show: false });
  assert.deepEqual(desktopNoticeText({ failed: "other" }, undefined), { show: true, text: null });
  // The session has ended since the switches were read: nothing, as in the service worker.
  assert.deepEqual(desktopNoticeText({ failed: "unauthenticated" }, undefined), { show: false });
});

test("the desktop app does not catch up on what came before a quiet time ended, however late it hears of it", () => {
  const ended = (endedAt) => ({ until: null, reason: null, beginsAt: null, endedAt, notifyAnyway: false });
  const text = { title: "Ada", body: "Hello", createdAt: new Date(NOW).toISOString() };
  assert.deepEqual(desktopNoticeText({ data: text }, ended(new Date(NOW + 3000).toISOString())), { show: false });
  assert.deepEqual(desktopNoticeText({ data: text }, ended(new Date(NOW - 3000).toISOString())), { show: true, text });
  assert.deepEqual(desktopNoticeText({ data: text }, ended(null)), { show: true, text });
});

test("Web Push needs the browser's permission and the switch in the profile", () => {
  assert.equal(wantsPush("granted", true), true);
  assert.equal(wantsPush("granted", false), false);
  for (const access of ["default", "denied", "unsupported"]) {
    assert.equal(wantsPush(access, true), false);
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
  // "Join" on the notification of a call names the call; a call that cannot be read is left out.
  assert.deepEqual(parseWorkerRequest({ ...request, callId: "k1" }), { ...request, callId: "k1" });
  assert.deepEqual(parseWorkerRequest({ ...request, callId: "" }), request);
  assert.deepEqual(parseWorkerRequest({ ...request, callId: 5 }), request);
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

test("the app's icon counts unread direct messages and mentions, not replies in threads or other messages", () => {
  assert.deepEqual(BADGE_KINDS, ["direct", "mention"]);
  assert.equal(badgeCount([]), 0);
  assert.equal(
    badgeCount([{ kind: "direct" }, { kind: "mention" }, { kind: "thread" }, { kind: "message" }, { kind: "direct" }]),
    3,
  );
  // A direct message that mentions the person has one notification: it counts once.
  assert.equal(badgeCount([{ kind: "mention" }]), 1);
});
