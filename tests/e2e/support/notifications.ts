import { randomUUID } from "node:crypto";
import { expect, type Page, type Worker } from "@playwright/test";

/** Was ein Test vom Browser der Seite vorgibt. */
export interface BrowserSetup {
  /** Die Erlaubnis für Benachrichtigungen beim Laden der Seite. */
  access?: "default" | "granted" | "denied";
  /** Was die Person antwortet, wenn der Browser fragt. Ohne Angabe erlaubt sie es. */
  answer?: "default" | "granted" | "denied";
  /** Ob jemand vor dem Fenster sitzt. */
  focused?: boolean;
  /** Der Tab liegt im Hintergrund: Der Browser nennt das Dokument verborgen. */
  hidden?: boolean;
  /** Die Adresse, unter der der Push-Dienst des Browsers ihn weckt. Ohne Angabe eine, die der lokale Cluster annimmt. */
  endpoint?: string;
  /** Der Push-Dienst des Browsers nimmt keine Anmeldung an. */
  pushRefused?: boolean;
}

/** Eine Benachrichtigung, wie die Anwendung sie dem Browser übergibt. */
export interface ShownNotification {
  title: string;
  body: string;
  tag: string;
  data: { spaceId: string; conversationId: string; messageId: string; url: string };
}

interface FakeBrowser {
  access: "default" | "granted" | "denied";
  focused: boolean;
  shown: ShownNotification[];
}

// Unter diesem Namen legt `fakeBrowser` seinen Stand an der Seite ab.
const STATE = "nachoE2eBrowser";
// Wie oft sich der Browser bei seinem Push-Dienst abgemeldet hat. Der Zähler überlebt das Laden einer Seite: Nach der Abmeldung von der Anwendung steht eine andere da.
const UNSUBSCRIBED = "nachoE2eUnsubscribed";

/**
 * Stellt den Browser der Seite ab ihrem nächsten Laden nach, wo der Browser der Tests es nicht selbst kann: Ohne
 * Fenster erlaubt Chromium keine Benachrichtigungen und kennt keinen Push-Dienst, und Playwright gibt jeder Seite
 * den Fokus. Erlaubnis, Fokus, das Anzeigen und die Anmeldung beim Push-Dienst kommen deshalb vom Test. Echt bleiben
 * der Service Worker, die Events und jeder Aufruf der API. Die Adresse des Push-Dienstes liegt unter einem Namen, den
 * die lokalen Values erlauben und unter dem niemand antwortet (dev/values.local.yaml).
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
    const state: FakeBrowser = { access: given.access, focused: given.focused, shown: [] };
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
    ServiceWorkerRegistration.prototype.showNotification = async (title: string, options?: NotificationOptions) => {
      state.shown.push({ title, ...options } as ShownNotification);
    };
    // Was zu einer Nachricht schon dasteht: Danach fragt die Seite, bevor sie nur allgemein Bescheid sagt.
    ServiceWorkerRegistration.prototype.getNotifications = async (filter?: GetNotificationOptions) =>
      state.shown.filter((shown) => filter?.tag === undefined || shown.tag === filter.tag) as unknown as Notification[];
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
 * Schreibt mit, zu welchen Nachrichten die Seite den Text einer Benachrichtigung holt. Was sie nicht zeigen will,
 * fragt sie gar nicht erst an: Dass nichts gezeigt wurde, bewiese das allein nicht.
 */
export function textRequests(page: Page): string[] {
  const asked: string[] = [];
  page.on("request", (request) => {
    const match = /^\/api\/v1\/spaces\/[^/]+\/notifications\/([^/]+)$/.exec(new URL(request.url()).pathname);
    if (match?.[1] !== undefined) {
      asked.push(match[1]);
    }
  });
  return asked;
}

/** Wie oft sich der Browser der Seite bei seinem Push-Dienst abgemeldet hat. */
export function unsubscribedBy(page: Page): Promise<number> {
  return page.evaluate((name) => Number(sessionStorage.getItem(name) ?? "0"), UNSUBSCRIBED);
}

/** Was die Seite dem Browser bisher zu zeigen gab, in dieser Reihenfolge. */
export function shownBy(page: Page): Promise<ShownNotification[]> {
  return page.evaluate((name) => (window as unknown as Record<string, FakeBrowser>)[name]?.shown ?? [], STATE);
}

/** Setzt jemanden vor das Fenster oder nimmt ihn weg. */
export async function setFocused(page: Page, focused: boolean): Promise<void> {
  await page.evaluate(
    ({ name, value }) => {
      const state = (window as unknown as Record<string, FakeBrowser>)[name];
      if (state !== undefined) {
        state.focused = value;
      }
    },
    { name: STATE, value: focused },
  );
}

// Was der Service Worker der Anwendung an seinem globalen Objekt trägt (apps/web/public/sw.js) und was der Test dort ablegt.
interface WorkerScope {
  registration: { showNotification: (title: string, options?: object) => Promise<void> };
  announce: () => Promise<void>;
  open: (data: unknown) => Promise<void>;
  readState: () => Promise<{ account: string | null; known: { id: string }[] }>;
  nachoE2eShown?: ShownNotification[];
}

/** Der Service Worker der Anwendung im Browser der Seite, sobald er läuft. */
export async function workerOf(page: Page): Promise<Worker> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  const worker = page
    .context()
    .serviceWorkers()
    .find((candidate) => new URL(candidate.url()).pathname === "/sw.js");
  expect(worker, "der Service Worker der Anwendung läuft").toBeDefined();
  return worker as Worker;
}

/** Lässt den Service Worker festhalten, was er zeigen würde: Ohne Erlaubnis des Browsers scheiterte er daran. */
export async function recordIn(worker: Worker): Promise<void> {
  await worker.evaluate(() => {
    const scope = globalThis as unknown as WorkerScope;
    const shown: ShownNotification[] = [];
    scope.nachoE2eShown = shown;
    scope.registration.showNotification = async (title, options) => {
      shown.push({ title, ...options } as ShownNotification);
    };
  });
}

/** Was der Service Worker seit `recordIn` zeigte, in dieser Reihenfolge. */
export function shownIn(worker: Worker): Promise<ShownNotification[]> {
  return worker.evaluate(() => (globalThis as unknown as WorkerScope).nachoE2eShown ?? []);
}

/** Weckt den Service Worker, wie es ein Push täte: Er fragt die API, was neu ist, und zeigt es. */
export async function wake(worker: Worker): Promise<void> {
  await worker.evaluate(() => (globalThis as unknown as WorkerScope).announce());
}

/**
 * Der Klick auf eine Benachrichtigung: Der Service Worker bittet ein offenes Fenster, die Nachricht zu öffnen. Das
 * Fenster nach vorn zu holen erlaubt der Browser nur nach einem echten Klick; daran darf der Aufruf hier scheitern.
 */
export async function clickNotification(worker: Worker, notification: ShownNotification): Promise<void> {
  await worker.evaluate(async (data) => {
    try {
      await (globalThis as unknown as WorkerScope).open(data);
    } catch {
      // Nur der Fokus fehlt: Gebeten hat der Worker das Fenster schon.
    }
  }, notification.data);
}

/** Die Nachrichten, von deren Benachrichtigungen der Service Worker weiß: Die zeigt ein Push nicht als neu. */
export async function knownTo(worker: Worker): Promise<string[]> {
  const state = await worker.evaluate(() => (globalThis as unknown as WorkerScope).readState());
  return state.known.map((entry) => entry.id);
}

/** Der Account, dem gehört, was der Service Worker weiß; null, solange ihm keine Seite einen genannt hat. */
export async function accountOf(worker: Worker): Promise<string | null> {
  const state = await worker.evaluate(() => (globalThis as unknown as WorkerScope).readState());
  return state.account;
}

/**
 * Wartet, bis die API der Person der Seite genau diese Nachrichten als Benachrichtigungen nennt, die zuletzt
 * entstandene zuerst. Die Reihenfolge steht nur fest, wenn der Test auf jede Benachrichtigung wartet, bevor er die
 * nächste Nachricht schreibt: Zwei Jobs nebeneinander werden fertig, wie es kommt.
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
