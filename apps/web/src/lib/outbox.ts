import type { components } from "./api/schema";

type Message = components["schemas"]["Message"];

// Eine Nachricht, die der Server noch nicht bestätigt hat. Ihre `clientId` bleibt über alle Versuche dieselbe, damit keine zweite entsteht.
export interface OutgoingMessage {
  clientId: string;
  body: string;
  createdAt: string;
  status: "sending" | "failed";
  // Woran der letzte Versuch scheiterte; null, solange er läuft.
  error: unknown;
}

export function queued(
  outbox: readonly OutgoingMessage[],
  clientId: string,
  body: string,
  now: Date,
): OutgoingMessage[] {
  if (outbox.some((entry) => entry.clientId === clientId)) {
    return [...outbox];
  }
  return [...outbox, { clientId, body, createdAt: now.toISOString(), status: "sending", error: null }];
}

function changed(
  outbox: readonly OutgoingMessage[],
  clientId: string,
  change: (entry: OutgoingMessage) => OutgoingMessage,
): OutgoingMessage[] {
  return outbox.map((entry) => (entry.clientId === clientId ? change(entry) : entry));
}

export function failed(outbox: readonly OutgoingMessage[], clientId: string, error: unknown): OutgoingMessage[] {
  return changed(outbox, clientId, (entry) => ({ ...entry, status: "failed", error }));
}

export function retried(outbox: readonly OutgoingMessage[], clientId: string): OutgoingMessage[] {
  return changed(outbox, clientId, (entry) => ({ ...entry, status: "sending", error: null }));
}

// Bestätigt oder verworfen: Die Nachricht wartet nicht mehr.
export function settled(outbox: readonly OutgoingMessage[], clientId: string): OutgoingMessage[] {
  return outbox.filter((entry) => entry.clientId !== clientId);
}

// Ob gerade etwas zum Server unterwegs ist; Gescheitertes wartet nur auf die Person.
export function isSending(outbox: readonly OutgoingMessage[]): boolean {
  return outbox.some((entry) => entry.status === "sending");
}

// Was noch als ungesendet zu zeigen ist: Steht die Nachricht schon im Verlauf, hat Antwort oder Event sie ersetzt.
export function pendingOutgoing(
  outbox: readonly OutgoingMessage[],
  messages: readonly Message[],
  ownMemberId: string,
): OutgoingMessage[] {
  if (outbox.length === 0) {
    return [];
  }
  const stored = new Set(
    messages.filter((message) => message.author.id === ownMemberId).map((message) => message.clientId),
  );
  return outbox.filter((entry) => !stored.has(entry.clientId));
}
