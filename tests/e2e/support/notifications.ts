import { randomUUID } from "node:crypto";
import { type BrowserContext, expect, type Page, type Worker } from "@playwright/test";

/** What a test sets up for the browser of the page. */
export interface BrowserSetup {
  /** The permission for notifications when the page loads. */
  access?: "default" | "granted" | "denied";
  /** What the person answers when the browser asks. If not given, they allow it. */
  answer?: "default" | "granted" | "denied";
  /** Whether someone sits in front of the window. */
  focused?: boolean;
  /** The tab is in the background: the browser calls the document hidden. */
  hidden?: boolean;
  /**
   * The address at which the push service of the browser wakes it. If not given, one that the local cluster accepts.
   */
  endpoint?: string;
  /** The push service of the browser accepts no subscription. */
  pushRefused?: boolean;
}

/** A notification as the application hands it to the browser. */
export interface ShownNotification {
  title: string;
  body: string;
  tag: string;
  badge?: string;
  icon?: string;
  actions?: { action: string; title: string }[];
  data: {
    spaceId: string;
    conversationId: string;
    messageId: string;
    url: string;
    seq?: number;
    threadRootId?: string | null;
  };
}

interface FakeBrowser {
  access: "default" | "granted" | "denied";
  focused: boolean;
  shown: ShownNotification[];
  played: number;
}

// Under this name `fakeBrowser` stores its state on the page.
const STATE = "nachoE2eBrowser";
// How often the browser has unsubscribed from its push service. The counter survives loading a page: after signing out
// of the application a different page is shown.
const UNSUBSCRIBED = "nachoE2eUnsubscribed";

/**
 * From its next load on, imitates the browser of the page where the browser of the tests cannot do it itself: without a
 * window Chromium allows no notifications and knows no push service, and Playwright gives every page the focus.
 * Permission, focus, showing notifications, playing a sound and the subscription at the push service therefore come
 * from the test. The service worker, the events and every API request stay real. The address of the push service uses
 * a host name that the local values allow and that nobody answers on (dev/values.local.yaml).
 */
export async function fakeBrowser(page: Page, setup: BrowserSetup = {}): Promise<string> {
  const endpoint = setup.endpoint ?? `https://push.nacho.localhost/${randomUUID()}`;
  const start = {
    access: setup.access ?? "granted",
    answer: setup.answer ?? "granted",
    focused: setup.focused ?? false,
    hidden: setup.hidden ?? false,
    refused: setup.pushRefused ?? false,
    endpoint,
    name: STATE,
    unsubscribed: UNSUBSCRIBED,
  };
  await page.addInitScript((given) => {
    const state: FakeBrowser = { access: given.access, focused: given.focused, shown: [], played: 0 };
    Object.defineProperty(window, given.name, { value: state });
    Object.defineProperty(Notification, "permission", { configurable: true, get: () => state.access });
    Notification.requestPermission = async () => {
      state.access = given.answer;
      return state.access;
    };
    Document.prototype.hasFocus = () => state.focused;
    if (given.hidden) {
      Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => "hidden" });
      Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => true });
    }
    // The page shows no notification itself: whatever it would show, the test finds here.
    ServiceWorkerRegistration.prototype.showNotification = async (title: string, options?: NotificationOptions) => {
      state.shown.push({ title, ...options } as ShownNotification);
    };
    // The browser plays the sound only in a page the person has used; whether it would, the application asks itself.
    HTMLMediaElement.prototype.play = async () => {
      state.played += 1;
    };
    let subscription: PushSubscription | null = null;
    PushManager.prototype.getSubscription = async () => subscription;
    PushManager.prototype.subscribe = async (options?: PushSubscriptionOptionsInit) => {
      if (given.refused) {
        throw new DOMException("Registration failed - push service error", "AbortError");
      }
      const key = options?.applicationServerKey;
      subscription = {
        endpoint: given.endpoint,
        options: { applicationServerKey: key instanceof Uint8Array ? key.buffer : null, userVisibleOnly: true },
        unsubscribe: async () => {
          subscription = null;
          sessionStorage.setItem(
            given.unsubscribed,
            String(Number(sessionStorage.getItem(given.unsubscribed) ?? "0") + 1),
          );
          return true;
        },
      } as unknown as PushSubscription;
      return subscription;
    };
  }, start);
  return endpoint;
}

/**
 * Records for which messages the browser fetches the text of a notification: the service worker does, for every tab of
 * the context. What it does not want to show it does not even request: the fact that nothing was shown would not prove
 * that on its own.
 */
export function textRequests(context: BrowserContext): string[] {
  const asked: string[] = [];
  context.on("request", (request) => {
    const match = /^\/api\/v1\/spaces\/[^/]+\/notifications\/([^/]+)$/.exec(new URL(request.url()).pathname);
    if (match?.[1] !== undefined) {
      asked.push(match[1]);
    }
  });
  return asked;
}

/** How often the browser of the page has unsubscribed from its push service. */
export function unsubscribedBy(page: Page): Promise<number> {
  return page.evaluate((name) => Number(sessionStorage.getItem(name) ?? "0"), UNSUBSCRIBED);
}

/** What the page has given the browser to show itself so far, in this order. */
export function shownBy(page: Page): Promise<ShownNotification[]> {
  return page.evaluate((name) => (window as unknown as Record<string, FakeBrowser>)[name]?.shown ?? [], STATE);
}

/** How often the page has played the sound of a notification. */
export function playedBy(page: Page): Promise<number> {
  return page.evaluate((name) => (window as unknown as Record<string, FakeBrowser>)[name]?.played ?? 0, STATE);
}

// What the service worker of the application carries on its global object (apps/web/public/sw.js) and what the test
// stores there.
interface WorkerScope {
  registration: {
    showNotification: (title: string, options?: object) => Promise<void>;
    getNotifications: () => Promise<object[]>;
  };
  clients: { matchAll: (options?: object) => Promise<object[]> };
  announce: () => Promise<void>;
  open: (data: unknown) => Promise<void>;
  markRead: (notification: { data: unknown; close: () => void }) => Promise<void>;
  inTurn: (run: () => Promise<void>) => Promise<void>;
  readState: () => Promise<{ account: string | null; known: { id: string }[] }>;
  nachoE2eShown?: ShownNotification[];
  nachoE2eClosed?: string[];
  nachoE2eLooking?: boolean;
}

/** The service worker of the application in the browser of the page, as soon as it runs. */
export async function workerOf(page: Page): Promise<Worker> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  const worker = page
    .context()
    .serviceWorkers()
    .find((candidate) => new URL(candidate.url()).pathname === "/sw.js");
  expect(worker, "the service worker of the application is running").toBeDefined();
  return worker as Worker;
}

/**
 * Makes the service worker record what it would show: without permission from the browser it would fail at showing it.
 */
export async function recordIn(worker: Worker): Promise<void> {
  await worker.evaluate(() => {
    const scope = globalThis as unknown as WorkerScope;
    const shown: ShownNotification[] = [];
    const closed: string[] = [];
    scope.nachoE2eShown = shown;
    scope.nachoE2eClosed = closed;
    scope.registration.showNotification = async (title, options) => {
      shown.push({ title, ...options } as ShownNotification);
    };
    scope.registration.getNotifications = async () =>
      shown
        .filter(({ tag }) => !closed.includes(tag))
        .map((notification) => ({ ...notification, close: () => closed.push(notification.tag) }));
  });
}

/** For which messages the service worker still shows a notification since `recordIn`, each once. */
export async function stillShownIn(worker: Worker): Promise<string[]> {
  const open = await worker.evaluate(() => {
    const scope = globalThis as unknown as WorkerScope;
    return (scope.nachoE2eShown ?? []).map(({ tag }) => tag).filter((tag) => !scope.nachoE2eClosed?.includes(tag));
  });
  return [...new Set(open)];
}

/**
 * Makes the service worker see the windows of the application as the test says: whether the person sits in front of
 * one of them. Playwright gives every page the focus, and its tabs in the background are not hidden.
 */
export async function setLooking(worker: Worker, looking: boolean): Promise<void> {
  await worker.evaluate((value) => {
    const scope = globalThis as unknown as WorkerScope;
    const faked = scope.nachoE2eLooking !== undefined;
    scope.nachoE2eLooking = value;
    if (faked) {
      return;
    }
    const real = scope.clients.matchAll.bind(scope.clients);
    scope.clients.matchAll = async (options) =>
      (await real(options)).map(
        (client) =>
          new Proxy(client, {
            get(target, property) {
              if (property === "focused") {
                return scope.nachoE2eLooking;
              }
              if (property === "visibilityState") {
                return scope.nachoE2eLooking ? "visible" : "hidden";
              }
              const found: unknown = Reflect.get(target, property, target);
              return typeof found === "function" ? found.bind(target) : found;
            },
          }),
      );
  }, looking);
}

// What waits in the service worker for the end of an interval: a binding of its script, not a property of its global
// object.
declare const held: unknown;

/**
 * Waits until the service worker has decided everything that pages handed it so far: nothing is in line, and nothing
 * waits for the end of an interval. Only then does the fact that it showed nothing prove anything.
 */
export async function expectSettled(worker: Worker): Promise<void> {
  await expect
    .poll(() =>
      worker.evaluate(async () => {
        await (globalThis as unknown as WorkerScope).inTurn(async () => {});
        return held === null;
      }),
    )
    .toBe(true);
}

/**
 * "Mark as read" on a notification, as the browser hands the action to the service worker. Returns whether the
 * notification was closed.
 */
export async function markRead(worker: Worker, notification: ShownNotification): Promise<boolean> {
  return worker.evaluate(async (data) => {
    let closed = false;
    await (globalThis as unknown as WorkerScope).markRead({
      data,
      close: () => {
        closed = true;
      },
    });
    return closed;
  }, notification.data);
}

/** What the service worker has shown since `recordIn`, in this order. */
export function shownIn(worker: Worker): Promise<ShownNotification[]> {
  return worker.evaluate(() => (globalThis as unknown as WorkerScope).nachoE2eShown ?? []);
}

/** Wakes the service worker as a push would: it asks the API what is new and shows it. */
export async function wake(worker: Worker): Promise<void> {
  await worker.evaluate(() => (globalThis as unknown as WorkerScope).announce());
}

/**
 * The click on a notification: the service worker asks an open window to open the message. The browser only allows
 * bringing the window to the front after a real click; the call here may fail at that.
 */
export async function clickNotification(worker: Worker, notification: ShownNotification): Promise<void> {
  await worker.evaluate(async (data) => {
    try {
      await (globalThis as unknown as WorkerScope).open(data);
    } catch {
      // Only the focus is missing: the worker has already asked the window.
    }
  }, notification.data);
}

/** The messages whose notifications the service worker knows about: a push does not show those as new. */
export async function knownTo(worker: Worker): Promise<string[]> {
  const state = await worker.evaluate(() => (globalThis as unknown as WorkerScope).readState());
  return state.known.map((entry) => entry.id);
}

/** The account that owns what the service worker knows; null as long as no page has named one to it. */
export async function accountOf(worker: Worker): Promise<string | null> {
  const state = await worker.evaluate(() => (globalThis as unknown as WorkerScope).readState());
  return state.account;
}

/**
 * Waits until the API lists exactly these messages as notifications for the person of the page, the most recently
 * created first. The order is only fixed if the test waits for each notification before it writes the next message: two
 * jobs side by side finish in whatever order they happen to.
 */
export async function expectNotified(page: Page, messageIds: string[]): Promise<void> {
  await expect
    .poll(async () => {
      const response = await page.request.get("/api/v1/notifications?limit=50");
      const list = (await response.json()) as { items: { messageId: string }[] };
      return list.items.map((item) => item.messageId);
    })
    .toEqual(messageIds);
}
