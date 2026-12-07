import type { MessageNotification, NotificationLevel } from "../types/index.ts";

// A conversation's levels, from loud to quiet.
export const NOTIFICATION_LEVELS = ["all", "mentions", "muted"] as const satisfies readonly NotificationLevel[];

// Whether the browser may show notifications; "unsupported" where it cannot.
export type NotificationAccess = "unsupported" | "default" | "granted" | "denied";

// The state of Web Push in this browser. "unavailable": the environment does not offer it. "refused": the browser's
// push service did not accept the subscription. "failed": the server did not provide its key or did not accept the
// address.
export type PushState = "unsupported" | "off" | "pending" | "on" | "unavailable" | "refused" | "failed";

// What one run of the Web Push subscription does. "leave": unsubscribe from the push service and the server. "wait":
// the server's key is still loading. "join": subscribe with the push service and give the server the address. The
// others stand for the state that then applies.
export type PushStep = "unsupported" | "leave" | "failed" | "wait" | "unavailable" | "join";

// `wanted`: permission and switch are set. `unknown`: the server's key could not be loaded. `serverKey`: undefined
// while it loads; null if the environment offers no Web Push. Unsubscribing happens even when the server is not
// responding at the moment: whoever wants nothing gets nothing.
export function pushStep(input: {
  supported: boolean;
  wanted: boolean;
  unknown: boolean;
  serverKey: string | null | undefined;
}): PushStep {
  if (!input.supported) {
    return "unsupported";
  }
  if (!input.wanted) {
    return "leave";
  }
  if (input.unknown) {
    return "failed";
  }
  if (input.serverKey === undefined) {
    return "wait";
  }
  return input.serverKey === null ? "unavailable" : "join";
}

// What the service worker learns from the page and what it tells the page (public/sw.js): what the page has heard
// about, who is signed in and when the person signs out.
export type WorkerNotice =
  | { type: "seen"; messageId: string }
  | { type: "account"; accountId: string }
  | { type: "forget" };
export interface WorkerRequest {
  type: "open";
  spaceId: string;
  conversationId: string;
  messageId: string;
}
// What the page answers to the service worker's question: whether it can open the message.
export interface WorkerAnswer {
  able: boolean;
}

// The service worker's word to the one window that is to open the message.
export function isWorkerGo(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as Record<string, unknown>).type === "go";
}

// The pace at which an open page shows notifications: at most one per interval, and of what arrives during the
// interval, only the newest. `busy`: one is being shown, or its interval is still running.
export interface Pace<T> {
  waiting: T | null;
  busy: boolean;
}

export function idlePace<T>(): Pace<T> {
  return { waiting: null, busy: false };
}

// Something new arrives. `start` says whether the page shows what is waiting now; otherwise it gets its turn after the
// running interval and replaces whatever was waiting until then.
export function offered<T>(pace: Pace<T>, item: T): { pace: Pace<T>; start: boolean } {
  return { pace: { waiting: item, busy: true }, start: !pace.busy };
}

// The interval is over, or the page starts: `item` is what to show now; null if nothing is waiting. The pace then goes
// idle.
export function taken<T>(pace: Pace<T>): { pace: Pace<T>; item: T | null } {
  return { pace: { waiting: null, busy: pace.waiting !== null }, item: pace.waiting };
}

// Only a window nobody is sitting in front of shows a notification: whoever is looking sees the counters.
export function showsNotification(access: NotificationAccess, enabled: boolean, focused: boolean): boolean {
  return access === "granted" && enabled && !focused;
}

// Web Push needs the browser's permission and the switch in the profile.
export function wantsPush(access: NotificationAccess, enabled: boolean): boolean {
  return access === "granted" && enabled;
}

// The server's public key arrives as base64url; the browser wants the bytes. null for anything that is not such a key.
export function keyBytes(key: string): Uint8Array<ArrayBuffer> | null {
  if (key === "" || !/^[A-Za-z0-9_-]+$/.test(key)) {
    return null;
  }
  const padded = key
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(key.length / 4) * 4, "=");
  let decoded: string;
  try {
    decoded = atob(padded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index);
  }
  return bytes;
}

// Whether a subscription with the push service exists for this key: subscribed with a different one, the push service
// would accept nothing from the server.
export function sameKey(current: ArrayBuffer | null | undefined, key: Uint8Array): boolean {
  if (current == null || current.byteLength !== key.byteLength) {
    return false;
  }
  const bytes = new Uint8Array(current);
  return bytes.every((byte, index) => byte === key[index]);
}

// What the browser shows for a notification and what its click receives. The service worker (public/sw.js) gives it the
// same shape.
export function notificationOptions(notification: MessageNotification): NotificationOptions {
  return {
    body: notification.body,
    tag: notification.messageId,
    data: {
      spaceId: notification.spaceId,
      conversationId: notification.conversationId,
      messageId: notification.messageId,
      url: notification.permalink,
    },
  };
}

function isId(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

// Nobody has checked what the service worker sends: only the request to open a message is read.
export function parseWorkerRequest(data: unknown): WorkerRequest | null {
  if (typeof data !== "object" || data === null) {
    return null;
  }
  const { type, spaceId, conversationId, messageId } = data as Record<string, unknown>;
  if (type !== "open" || !isId(spaceId) || !isId(conversationId) || !isId(messageId)) {
    return null;
  }
  return { type, spaceId, conversationId, messageId };
}
