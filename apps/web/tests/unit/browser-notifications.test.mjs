import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { WORKER_RETRY_MS } from "../../src/constants/chat.ts";

test("if registering the service worker fails, the tab retries on its own after a minute", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  // The browser as the page sees it: the first load of the service worker fails, the second succeeds.
  const registration = { scope: "/" };
  let attempts = 0;
  const serviceWorker = {
    register: async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new TypeError("Failed to register a ServiceWorker: A bad HTTP response code (503) was received.");
      }
      return registration;
    },
    ready: Promise.resolve(registration),
  };
  Object.defineProperty(globalThis, "navigator", { value: { serviceWorker }, configurable: true });
  globalThis.Notification = { permission: "granted" };
  const { notificationAccess, watchNotificationAccess, workerRegistration } = await import(
    "../../src/lib/browser-notifications.ts"
  );
  const heard = [];
  const stop = watchNotificationAccess((access) => heard.push(access));

  assert.equal(await workerRegistration(), null);
  assert.equal(notificationAccess(), "unsupported");
  assert.deepEqual(heard, ["unsupported"]);

  // Nobody has to ask for it: the timer schedules the next attempt.
  mock.timers.tick(WORKER_RETRY_MS - 1);
  assert.equal(attempts, 1);
  mock.timers.tick(1);
  assert.equal(attempts, 2);
  assert.equal(await workerRegistration(), registration);
  assert.equal(notificationAccess(), "granted");
  // Whoever is watching (profile, Web Push subscription) learns that it works now.
  assert.deepEqual(heard, ["unsupported", "granted"]);

  // Once it succeeded, there is no further attempt.
  mock.timers.tick(WORKER_RETRY_MS);
  assert.equal(attempts, 2);
  stop();
  mock.timers.reset();
});
