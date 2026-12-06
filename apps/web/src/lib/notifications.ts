import type { MessageNotification, NotificationLevel } from "../types/index.ts";

// Die Stufen einer Konversation, von laut nach leise.
export const NOTIFICATION_LEVELS = ["all", "mentions", "muted"] as const satisfies readonly NotificationLevel[];

// Ob der Browser Benachrichtigungen zeigen darf; "unsupported", wo er es nicht kann.
export type NotificationAccess = "unsupported" | "default" | "granted" | "denied";

// Wie es um Web Push in diesem Browser steht. "unavailable": Die Umgebung bietet keines an. "refused": Der Push-Dienst des Browsers nahm die Anmeldung nicht. "failed": Der Server nannte seinen Schlüssel nicht oder nahm die Adresse nicht.
export type PushState = "unsupported" | "off" | "pending" | "on" | "unavailable" | "refused" | "failed";

// Was ein Lauf der Anmeldung für Web Push tut. "leave": beim Push-Dienst und beim Server abmelden. "wait": Der Schlüssel des Servers lädt noch. "join": beim Push-Dienst anmelden und dem Server die Adresse nennen. Die übrigen stehen für den Stand, der dann gilt.
export type PushStep = "unsupported" | "leave" | "failed" | "wait" | "unavailable" | "join";

// `wanted`: Erlaubnis und Schalter stehen. `unknown`: Der Schlüssel des Servers war nicht zu laden. `serverKey`: undefined, solange er lädt; null, wenn die Umgebung kein Web Push anbietet. Abgemeldet wird auch, wenn der Server gerade nicht antwortet: Wer nichts will, bekommt nichts.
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

// Was der Service Worker von der Seite erfährt und was er ihr sagt (public/sw.js): wovon sie gehört hat, wer angemeldet ist und wann sich die Person abmeldet.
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
// Was die Seite dem Service Worker auf seine Frage antwortet: ob sie die Nachricht öffnen kann.
export interface WorkerAnswer {
  able: boolean;
}

// Das Wort des Service Workers an das eine Fenster, das die Nachricht öffnen soll.
export function isWorkerGo(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as Record<string, unknown>).type === "go";
}

// Der Takt, in dem eine offene Seite Benachrichtigungen zeigt: höchstens eine je Frist, und von dem, was in der Frist eintrifft, nur das Neueste. `busy`: Eine wird gerade gezeigt, oder ihre Frist läuft noch.
export interface Pace<T> {
  waiting: T | null;
  busy: boolean;
}

export function idlePace<T>(): Pace<T> {
  return { waiting: null, busy: false };
}

// Etwas Neues trifft ein. `start` sagt, ob die Seite jetzt zeigt, was wartet; sonst kommt es nach der laufenden Frist an die Reihe und verdrängt, was bis dahin wartete.
export function offered<T>(pace: Pace<T>, item: T): { pace: Pace<T>; start: boolean } {
  return { pace: { waiting: item, busy: true }, start: !pace.busy };
}

// Die Frist ist um, oder die Seite beginnt: `item` ist, was jetzt zu zeigen ist; null, wenn nichts wartet. Dann ruht der Takt.
export function taken<T>(pace: Pace<T>): { pace: Pace<T>; item: T | null } {
  return { pace: { waiting: null, busy: pace.waiting !== null }, item: pace.waiting };
}

// Eine Benachrichtigung zeigt nur ein Fenster, vor dem gerade niemand sitzt: Wer hinsieht, sieht die Zähler.
export function showsNotification(access: NotificationAccess, enabled: boolean, focused: boolean): boolean {
  return access === "granted" && enabled && !focused;
}

// Web Push braucht die Erlaubnis des Browsers und den Schalter im Profil.
export function wantsPush(access: NotificationAccess, enabled: boolean): boolean {
  return access === "granted" && enabled;
}

// Der öffentliche Schlüssel des Servers kommt als base64url; der Browser will die Bytes. null für alles, was kein solcher Schlüssel ist.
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

// Ob ein Abo beim Push-Dienst für diesen Schlüssel besteht: Mit einem anderen angemeldet, nähme der Push-Dienst nichts vom Server an.
export function sameKey(current: ArrayBuffer | null | undefined, key: Uint8Array): boolean {
  if (current == null || current.byteLength !== key.byteLength) {
    return false;
  }
  const bytes = new Uint8Array(current);
  return bytes.every((byte, index) => byte === key[index]);
}

// Was der Browser zu einer Benachrichtigung zeigt und was ihr Klick mitbekommt. Dieselbe Gestalt gibt ihr der Service Worker (public/sw.js).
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

// Was der Service Worker schickt, hat niemand geprüft: Gelesen wird nur die Bitte, eine Nachricht zu öffnen.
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
