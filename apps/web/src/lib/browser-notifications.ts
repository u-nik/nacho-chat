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

// Die einzige Stelle, die mit dem Service Worker und den Benachrichtigungen des Browsers spricht. Benachrichtigungen gibt es nur mit Service Worker: Ohne ihn zeigt ein Telefon keine, und nur er öffnet die Anwendung beim Klick.
const WORKER_PATH = "/sw.js";

let registered: Promise<ServiceWorkerRegistration | null> | undefined;
// Ob der Browser den Service Worker beim letzten Versuch verweigert hat.
let refused = false;
// Ob nach einer Verweigerung schon ein nächster Versuch ansteht.
let retrying = false;
const watchers = new Set<(access: NotificationAccess) => void>();

// Ohne Service Worker zeigt der Browser keine Benachrichtigung, was immer die Person erlaubt hat: Dann gilt er als einer, der es nicht kann.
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
    // Der Browser kann ihn verweigern (privates Fenster, Richtlinie), oder er war gerade nicht zu laden. Dann gibt es keine Benachrichtigungen; alles andere läuft. Weil es am Laden gelegen haben kann, versucht der Tab es nach einer Minute wieder; vom Ergebnis erfährt, wer zusieht (Profil, Anmeldung für Web Push).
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

// Der Service Worker dieses Browsers, einmal je Tab registriert; null, wo es keinen gibt. Was scheiterte, versucht der Tab nach einer Minute von selbst noch einmal.
export function workerRegistration(): Promise<ServiceWorkerRegistration | null> {
  registered ??= register();
  return registered;
}

// Fragt die Person, ob der Browser Benachrichtigungen zeigen darf. Der Browser fragt nur einmal; danach entscheidet sie in seinen Einstellungen.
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

// Meldet, wenn die Person die Erlaubnis in den Einstellungen des Browsers ändert oder sich zeigt, ob es einen Service Worker gibt.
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
        // Ohne diese Auskunft gilt der Stand beim Laden der Seite.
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

// Die Benachrichtigung zu einer Nachricht, deren Text gerade nicht zu holen war: Sie sagt nur, dass es Neues gibt. Der Klick öffnet die Nachricht in einem offenen Fenster, sonst die Anwendung. Steht zur Nachricht schon eine da (ein anderer Tab oder der Service Worker hatte den Text), bleibt die.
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

// Der Service Worker fragt nach dem Klick auf eine Benachrichtigung alle Fenster, ob sie die Nachricht öffnen können, und bittet dann eines. `prepare` gibt zurück, womit die Seite sie öffnet, oder null, wenn sie es nicht kann. Die Seite antwortet in jedem Fall sofort und öffnet erst auf sein Wort: Sonst sprängen alle Fenster zugleich dorthin.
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

// Meldet den Browser bei seinem Push-Dienst an und gibt die Adresse zurück, unter der er zu wecken ist; null, wo der Browser kein Web Push kann, sein Push-Dienst ablehnt oder in der Frist nicht antwortet. Ein Abo für einen anderen Schlüssel wird ersetzt: Der Push-Dienst nähme vom Server sonst nichts an.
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
  // Ein Push-Dienst, der nicht antwortet, hielte die Anmeldung sonst ohne Ende in der Schwebe.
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

// Meldet den Browser bei seinem Push-Dienst ab. true, wenn er angemeldet war: Dann kennt auch der Server noch eine Adresse.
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
