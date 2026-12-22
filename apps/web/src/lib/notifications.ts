import type { NotificationKind, NotificationLevel, NotificationRef } from "../types/index.ts";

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
// about, who is signed in and when the person signs out. The page hands over what it heard of (`heard`) for the worker
// to decide whether it is shown, with what the page knows of the switches in the profile; where the browser shows
// nothing anyway, it only reports it (`seen`).
export type WorkerNotice =
  | HeardNotice
  | { type: "seen"; messageId: string }
  | { type: "account"; accountId: string }
  | { type: "forget" };
export interface HeardNotice {
  type: "heard";
  spaceId: string;
  conversationId: string;
  messageId: string;
  browser: boolean;
  sound: boolean;
}
// What the service worker answers to `heard`: whether it showed the notification, and whether this page plays the
// sound for it.
export interface WorkerVerdict {
  shown: boolean;
  sound: boolean;
}
export const QUIET_VERDICT: WorkerVerdict = { shown: false, sound: false };
export interface WorkerRequest {
  type: "open";
  spaceId: string;
  conversationId: string;
  messageId: string;
  // The person chose "Join" on the notification of a call: the window joins it as well.
  callId?: string;
}
// What the page answers to the service worker's question: whether it can open the message.
export interface WorkerAnswer {
  able: boolean;
}

// The service worker's word to the one window that is to open the message.
export function isWorkerGo(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as Record<string, unknown>).type === "go";
}

// The service worker confirms at once that it has taken a notification (`heard`); its verdict follows. A worker of the
// previous build does not know the request and says nothing.
export function isWorkerTaken(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as Record<string, unknown>).type === "taken";
}

// Nobody has checked what the service worker answers: anything else than a verdict counts as nothing shown.
export function parseWorkerVerdict(data: unknown): WorkerVerdict {
  if (typeof data !== "object" || data === null) {
    return QUIET_VERDICT;
  }
  const { shown, sound } = data as Record<string, unknown>;
  return shown === true ? { shown, sound: sound === true } : QUIET_VERDICT;
}

// Only where the browser may show notifications does the page ask the service worker to show one; elsewhere it only
// tells the worker what it heard of.
export function asksToShow(access: NotificationAccess): boolean {
  return access === "granted";
}

// The page plays the sound only for what the worker showed at its request, with the switch on, and not in a page the
// person has never interacted with: the browser would refuse. `activated` is undefined where the browser does not say.
export function playsSound(verdict: WorkerVerdict, activated: boolean | undefined): boolean {
  return verdict.shown && verdict.sound && activated !== false;
}

// What became of a question the page asks the server for a notification of the desktop app: the answer, no session,
// gone, or no answer to go by.
export type Asked<T> = { data: T } | { failed: "unauthenticated" | "not_found" | "other" };

// The switches in the profile as they count for a notification of the desktop app, by the rules of the service worker
// (public/sw.js, switches), which the app does without: as the server names them at this moment, since another device
// may have changed them; if it does not answer, as the page knows them; without a session, none. A pod of an earlier
// release does not name the sound: then it is off.
export function desktopSwitches(
  asked: Asked<{ notifications: { browser: boolean; sound?: boolean } }>,
  known: { browser: boolean; sound?: boolean } | undefined,
): { browser: boolean; sound: boolean } {
  if ("data" in asked) {
    return { browser: asked.data.notifications.browser, sound: asked.data.notifications.sound === true };
  }
  if (asked.failed === "unauthenticated" || known === undefined) {
    return { browser: false, sound: false };
  }
  return { browser: known.browser, sound: known.sound === true };
}

// What the desktop app shows of a message (public/sw.js, decide): nothing for a message that is gone, or whose
// conversation the person has left, and nothing once the session has ended; without its text (null) that there is
// something.
export function desktopNoticeText<T>(asked: Asked<T>): { show: false } | { show: true; text: T | null } {
  if ("data" in asked) {
    return { show: true, text: asked.data };
  }
  return asked.failed === "other" ? { show: true, text: null } : { show: false };
}

// What the number on the app's icon counts: the unread direct messages and mentions across all Spaces. The page and the
// service worker (public/sw.js, BADGE_KINDS) ask the list of unread notifications for these kinds only.
export const BADGE_KINDS = ["direct", "mention"] as const satisfies readonly NotificationKind[];

// The number on the app's icon, from the list of unread notifications. Every message counts once, even a direct message
// that mentions the person. A server of the previous release lists every kind: the count leaves out the others itself.
// The service worker counts the same way (public/sw.js, badgeCount).
export function badgeCount(notifications: readonly Pick<NotificationRef, "kind">[]): number {
  return notifications.filter((notification) => (BADGE_KINDS as readonly string[]).includes(notification.kind)).length;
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

function isId(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

// Nobody has checked what the service worker sends: only the request to open a message is read.
export function parseWorkerRequest(data: unknown): WorkerRequest | null {
  if (typeof data !== "object" || data === null) {
    return null;
  }
  const { type, spaceId, conversationId, messageId, callId } = data as Record<string, unknown>;
  if (type !== "open" || !isId(spaceId) || !isId(conversationId) || !isId(messageId)) {
    return null;
  }
  return { type, spaceId, conversationId, messageId, ...(isId(callId) ? { callId } : {}) };
}
