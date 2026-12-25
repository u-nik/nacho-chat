import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { WORKER_TAKEN_MS, WORKER_VERDICT_MS } from "../../src/constants/chat.ts";
import { QUIET_VERDICT } from "../../src/lib/notifications.ts";

// The service worker as the page sees it. `answer` decides what it does with a notification the page hands it;
// `refusing`: it has been replaced and takes no more messages.
const posted = [];
let answer = () => {};
let refusing = false;
let updates = 0;
const active = {
  postMessage(message, transfer) {
    if (refusing) {
      throw new DOMException("The worker is redundant.", "InvalidStateError");
    }
    posted.push(message);
    if (message.type === "heard") {
      answer(transfer[0]);
    }
  },
};
const registration = {
  scope: "/",
  active,
  update: async () => {
    updates += 1;
  },
};
const serviceWorker = { register: async () => registration, ready: Promise.resolve(registration) };
Object.defineProperty(globalThis, "navigator", { value: { serviceWorker }, configurable: true });
globalThis.Notification = { permission: "granted" };
const { handToWorker } = await import("../../src/lib/browser-notifications.ts");

const heard = (messageId) => ({
  type: "heard",
  spaceId: "s",
  conversationId: "c",
  messageId,
  kind: "message",
  browser: true,
  sound: true,
});

// Messages between the page and the worker arrive in a later turn of the event loop.
async function settle() {
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function reset() {
  posted.length = 0;
  answer = () => {};
  refusing = false;
  updates = 0;
}

test("a current worker confirms at once; its verdict may then take its time", async () => {
  reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  let port;
  answer = (given) => {
    port = given;
    given.postMessage({ type: "taken" });
  };
  const verdict = handToWorker(heard("m1"));
  await settle();
  // Held for an interval and slow to fetch: past the deadline for the confirmation, the page still waits.
  mock.timers.tick(WORKER_TAKEN_MS);
  port.postMessage({ shown: true, sound: true });
  assert.deepEqual(await verdict, { shown: true, sound: true });
  assert.deepEqual(
    posted.map((message) => message.type),
    ["heard"],
  );
  assert.equal(updates, 0);

  // Confirmed, but no verdict at all: in the end nothing counts as shown, and the worker is not taken for an old one.
  const late = handToWorker(heard("m2"));
  await settle();
  mock.timers.tick(WORKER_VERDICT_MS);
  assert.deepEqual(await late, QUIET_VERDICT);
  assert.equal(updates, 0);
  mock.timers.reset();
});

test("a worker of the previous build says nothing: the page reports what it heard of, as that build's pages did, and has the browser fetch the current worker", async () => {
  reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  const verdict = handToWorker(heard("m3"));
  await settle();
  mock.timers.tick(WORKER_TAKEN_MS - 1);
  assert.equal(updates, 0);
  mock.timers.tick(1);
  assert.deepEqual(await verdict, QUIET_VERDICT);
  assert.deepEqual(posted.slice(1), [{ type: "seen", messageId: "m3", kind: "message" }]);
  assert.equal(updates, 1);

  // If the worker has been replaced in the meantime, the page still has the browser fetch the current one.
  const replaced = handToWorker(heard("m4"));
  await settle();
  refusing = true;
  mock.timers.tick(WORKER_TAKEN_MS);
  assert.deepEqual(await replaced, QUIET_VERDICT);
  assert.equal(updates, 2);
  mock.timers.reset();
});
