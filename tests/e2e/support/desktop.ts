import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";

// The page of an installation inside the desktop app (docs/specification.md 3.16). The app puts its bridge
// (apps/desktop/src-tauri/src/bridge.js) into its window before the page's scripts run; here the test puts the same
// script into the page and answers the app's commands itself, in place of Tauri. The app's own half (windows, the
// system's notifications, the menu) is not part of the browser tests.

const BRIDGE = readFileSync(new URL("../../../apps/desktop/src-tauri/src/bridge.js", import.meta.url), "utf8");
const APP_ORIGIN = new URL(process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443").origin;
// Under this name the page keeps what the app was asked, for the test to read.
const STATE = "nachoE2eDesktop";

/** A notification the page asked the app to show. */
export interface DesktopNotice {
  title: string;
  body: string;
  spaceId: string;
  conversationId: string;
  messageId: string;
}

/** What the app was asked since the page loaded last. */
export interface DesktopApp {
  /** The notifications the app showed. */
  shown: DesktopNotice[];
  /** How often the page asked for one, shown or not. */
  asked: number;
  /** The numbers the page put on the app's icon, in order. */
  badges: number[];
  /** How often the page played the sound of a notification. */
  played: number;
  /** How often the page registered a service worker or subscribed to Web Push. */
  registrations: number;
  subscriptions: number;
  /** Whether the person sits in front of the app's window: the app then shows no notification. */
  watching: boolean;
}

/** Puts the page into the app, from its next load on. */
export async function inDesktopApp(page: Page): Promise<void> {
  const stub = `(() => {
    const state = { shown: [], asked: 0, badges: [], played: 0, registrations: 0, subscriptions: 0, watching: false };
    Object.defineProperty(window, ${JSON.stringify(STATE)}, { value: state });
    // What the bridge calls; the app's commands of src/commands.rs.
    window.__TAURI_INTERNALS__ = {
      invoke: async (command, args) => {
        if (command === "desktop_badge") {
          state.badges.push(args.count);
          return null;
        }
        if (command === "desktop_notify") {
          state.asked += 1;
          if (state.watching) {
            return false;
          }
          state.shown.push(args.notice);
          return true;
        }
        throw new Error("the app knows no command " + command);
      },
    };
    HTMLMediaElement.prototype.play = async () => {
      state.played += 1;
    };
    if ("serviceWorker" in navigator) {
      const register = ServiceWorkerContainer.prototype.register;
      ServiceWorkerContainer.prototype.register = function (...args) {
        state.registrations += 1;
        return register.apply(this, args);
      };
    }
    if ("PushManager" in window) {
      const subscribe = PushManager.prototype.subscribe;
      PushManager.prototype.subscribe = function (...args) {
        state.subscriptions += 1;
        return subscribe.apply(this, args);
      };
    }
  })();`;
  await page.addInitScript({
    content: `${stub}\n${BRIDGE.replaceAll("__NACHO_ORIGIN__", JSON.stringify(APP_ORIGIN))}`,
  });
}

/** Has the app hand the page a request right as the page starts, before it listens: from its next load on. */
export async function deliverAtStart(page: Page, request: unknown): Promise<void> {
  await page.addInitScript({ content: `window.__nachoDesktopDeliver?.(${JSON.stringify(request)});` });
}

/** What the app was asked since the page loaded last. */
export async function desktopOf(page: Page): Promise<DesktopApp> {
  const app = await page.evaluate(
    (name) => structuredClone((window as unknown as Record<string, DesktopApp | undefined>)[name]),
    STATE,
  );
  if (app === undefined) {
    throw new Error("the page is not in the app (inDesktopApp)");
  }
  return app;
}

/** Whether the person sits in front of the app's window. */
export async function setWatching(page: Page, watching: boolean): Promise<void> {
  await page.evaluate(
    ([name, value]) => {
      const app = (window as unknown as Record<string, DesktopApp | undefined>)[name];
      if (app !== undefined) {
        app.watching = value;
      }
    },
    [STATE, watching] as [string, boolean],
  );
}

/** Hands the page a request of the app (src/shell.rs, deliver): a click on a notification, a command of the menu. */
export async function deliver(page: Page, request: unknown): Promise<void> {
  await page.evaluate((given) => {
    (window as unknown as { __nachoDesktopDeliver: (request: unknown) => void }).__nachoDesktopDeliver(given);
  }, request);
}
