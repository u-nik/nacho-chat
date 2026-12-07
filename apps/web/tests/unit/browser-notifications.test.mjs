import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { WORKER_RETRY_MS } from "../../src/constants/chat.ts";

test("scheitert die Registrierung des Service Workers, versucht der Tab es nach einer Minute von selbst wieder", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  // Der Browser, wie ihn die Seite sieht: Das erste Laden des Service Workers scheitert, das zweite gelingt.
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

  // Niemand muss danach fragen: Der Wecker stellt den nächsten Versuch.
  mock.timers.tick(WORKER_RETRY_MS - 1);
  assert.equal(attempts, 1);
  mock.timers.tick(1);
  assert.equal(attempts, 2);
  assert.equal(await workerRegistration(), registration);
  assert.equal(notificationAccess(), "granted");
  // Wer zusieht (Profil, Anmeldung für Web Push), erfährt, dass es jetzt geht.
  assert.deepEqual(heard, ["unsupported", "granted"]);

  // Gelungen, gibt es keinen weiteren Versuch.
  mock.timers.tick(WORKER_RETRY_MS);
  assert.equal(attempts, 2);
  stop();
  mock.timers.reset();
});
