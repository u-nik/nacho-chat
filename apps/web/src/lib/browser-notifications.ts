import { PUSH_SUBSCRIBE_MS, WORKER_RETRY_MS } from "../constants/chat.ts";
import type { MessageNotification } from "../types/index.ts";
import {
  isWorkerGo,
  keyBytes,
  type NotificationAccess,
  notificationOptions,
  parseWorkerRequest,
  sameKey,
  type WorkerAnswer,
  type WorkerNotice,
  type WorkerRequest,
} from "./notifications.ts";

// The only place that talks to the service worker and to the browser's notifications. Notifications exist only with a
// service worker: without it a phone shows none, and only the service worker opens the app on a click.
const WORKER_PATH = "/sw.js";

let registered: Promise<ServiceWorkerRegistration | null> | undefined;
// Whether the browser refused the service worker on the last attempt.
let refused = false;
// Whether a next attempt is already scheduled after a refusal.
let retrying = false;
const watchers = new Set<(access: NotificationAccess) => void>();

// Without a service worker the browser shows no notification, whatever the person has allowed: then the browser counts
// as one that cannot.
export function notificationAccess(): NotificationAccess {
  if (typeof Notification === "undefined" || !("serviceWorker" in navigator) || refused) {
    return "unsupported";
  }
  return Notification.permission;
}

async function register(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) {
    return null;
  }
  let registration: ServiceWorkerRegistration | null = null;
  try {
    await navigator.serviceWorker.register(WORKER_PATH, { scope: "/", updateViaCache: "none" });
    registration = await navigator.serviceWorker.ready;
    refused = false;
  } catch {
    // The browser can refuse it (private window, policy), or it could not be loaded just then. Then there are no
    // notifications; everything else runs. Because loading may have been the cause, the tab tries again after a minute;
    // whoever is watching (profile, Web Push subscription) learns the result.
    refused = true;
    if (!retrying) {
      retrying = true;
      setTimeout(() => {
        retrying = false;
        registered = register();
      }, WORKER_RETRY_MS);
    }
  }
  for (const changed of watchers) {
    changed(notificationAccess());
  }
  return registration;
}

// This browser's service worker, registered once per tab; null where there is none. If it failed, the tab tries again
// on its own after a minute.
export function workerRegistration(): Promise<ServiceWorkerRegistration | null> {
  registered ??= register();
  return registered;
}

// Asks the person whether the browser may show notifications. The browser asks only once; after that the person decides
// in its settings.
export async function requestNotificationAccess(): Promise<NotificationAccess> {
  if (notificationAccess() === "unsupported") {
    return "unsupported";
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return notificationAccess();
  }
}

// Reports when the person changes the permission in the browser's settings or when it becomes clear whether there is a
// service worker.
export function watchNotificationAccess(changed: (access: NotificationAccess) => void): () => void {
  let stopped = false;
  let status: PermissionStatus | undefined;
  const report = () => changed(notificationAccess());
  watchers.add(changed);
  if (notificationAccess() !== "unsupported" && "permissions" in navigator) {
    navigator.permissions
      .query({ name: "notifications" })
      .then((found) => {
        if (!stopped) {
          status = found;
          status.addEventListener("change", report);
        }
      })
      .catch(() => {
        // Without this information, the state at page load applies.
      });
  }
  return () => {
    stopped = true;
    watchers.delete(changed);
    status?.removeEventListener("change", report);
  };
}

export async function showMessageNotification(notification: MessageNotification): Promise<void> {
  const registration = await workerRegistration();
  await registration?.showNotification(notification.title, notificationOptions(notification));
}

// The notification for a message whose text could not be fetched just now: it only says that there is something new.
// The click opens the message in an open window, otherwise the app. If one is already shown for the message (another
// tab or the service worker had the text), that one stays.
export async function showPlainNotification(
  title: string,
  body: string,
  about: { spaceId: string; conversationId: string; messageId: string },
): Promise<void> {
  const registration = await workerRegistration();
  if (registration === null || (await registration.getNotifications({ tag: about.messageId })).length > 0) {
    return;
  }
  await registration.showNotification(title, {
    body,
    tag: about.messageId,
    data: { spaceId: about.spaceId, conversationId: about.conversationId, messageId: about.messageId, url: "/" },
  });
}

export async function tellWorker(notice: WorkerNotice): Promise<void> {
  const registration = await workerRegistration();
  registration?.active?.postMessage(notice);
}

// After a click on a notification, the service worker asks all windows whether they can open the message and then asks
// one of them to. `prepare` returns what the page opens it with, or null if it cannot. The page always answers
// immediately and opens only on the worker's word: otherwise all windows would jump there at once.
export function onWorkerRequest(prepare: (request: WorkerRequest) => (() => void) | null): () => void {
  if (!("serviceWorker" in navigator)) {
    return () => {};
  }
  const listen = (event: MessageEvent<unknown>) => {
    const request = parseWorkerRequest(event.data);
    const port = event.ports[0];
    if (request === null || port === undefined) {
      return;
    }
    const open = prepare(request);
    if (open !== null) {
      port.onmessage = (answer: MessageEvent<unknown>) => {
        if (isWorkerGo(answer.data)) {
          port.close();
          open();
        }
      };
    }
    port.postMessage({ able: open !== null } satisfies WorkerAnswer);
  };
  navigator.serviceWorker.addEventListener("message", listen);
  return () => navigator.serviceWorker.removeEventListener("message", listen);
}

// Subscribes the browser to its push service and returns the address under which it can be woken; null where the
// browser cannot do Web Push, its push service refuses or does not answer within the deadline. A subscription for a
// different key is replaced: otherwise the push service would accept nothing from the server.
export async function subscribeToPush(serverKey: string): Promise<string | null> {
  const key = keyBytes(serverKey);
  const registration = await workerRegistration();
  if (key === null || registration === null || !("pushManager" in registration)) {
    return null;
  }
  const subscribe = async (): Promise<string | null> => {
    const current = await registration.pushManager.getSubscription();
    if (current !== null) {
      if (sameKey(current.options.applicationServerKey, key)) {
        return current.endpoint;
      }
      await current.unsubscribe();
    }
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    return subscription.endpoint;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Otherwise a push service that does not answer would leave the subscription pending forever.
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PUSH_SUBSCRIBE_MS);
  });
  try {
    return await Promise.race([subscribe(), late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Unsubscribes the browser from its push service. true if it was subscribed: then the server also still knows an
// address.
export async function unsubscribeFromPush(): Promise<boolean> {
  const registration = await workerRegistration();
  if (registration === null || !("pushManager" in registration)) {
    return false;
  }
  try {
    const current = await registration.pushManager.getSubscription();
    if (current === null) {
      return false;
    }
    await current.unsubscribe();
    return true;
  } catch {
    return false;
  }
}

export function pushSupported(): boolean {
  return notificationAccess() !== "unsupported" && "PushManager" in window;
}
