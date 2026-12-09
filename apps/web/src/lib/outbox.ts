import type { components } from "./api/schema";
import type { OutgoingAttachment } from "./attachments.ts";

type Message = components["schemas"]["Message"];

// A message the server has not confirmed yet. Its `clientId` stays the same across all attempts so that no second one
// is created.
export interface OutgoingMessage {
  clientId: string;
  body: string;
  createdAt: string;
  status: "sending" | "failed";
  // Whom the text mentions, with the name from the composer: until the server confirms, only the client knows the names
  // behind the IDs.
  mentions: OutgoingMention[];
  // The text addresses everyone (`@channel`, `@here`).
  mentionsAll: boolean;
  // The files that go out with it: already uploaded, with the server's ID.
  attachments: OutgoingAttachment[];
  // What the last attempt failed on; null while it is running.
  error: unknown;
}

export interface OutgoingMention {
  id: string;
  name: string;
}

export function queued(
  outbox: readonly OutgoingMessage[],
  clientId: string,
  body: string,
  now: Date,
  mentions: readonly OutgoingMention[] = [],
  mentionsAll = false,
  attachments: readonly OutgoingAttachment[] = [],
): OutgoingMessage[] {
  if (outbox.some((entry) => entry.clientId === clientId)) {
    return [...outbox];
  }
  return [
    ...outbox,
    {
      clientId,
      body,
      createdAt: now.toISOString(),
      status: "sending",
      error: null,
      mentions: [...mentions],
      mentionsAll,
      attachments: [...attachments],
    },
  ];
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

// Confirmed or discarded: the message is no longer waiting.
export function settled(outbox: readonly OutgoingMessage[], clientId: string): OutgoingMessage[] {
  return outbox.filter((entry) => entry.clientId !== clientId);
}

// Whether anything is on its way to the server; whatever failed only waits for the person.
export function isSending(outbox: readonly OutgoingMessage[]): boolean {
  return outbox.some((entry) => entry.status === "sending");
}

// What is still to be shown as unsent: if the message is already in the history, the response or the event has replaced
// it.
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

// What a slice of a thread shows as unsent. At the end of the thread, everything that waits. In a slice that ends
// earlier, only what failed: a reply on its way appears at the end, where the view goes after sending, but a failure
// stays with its retry where the person is, even if the way to the end fails too.
export function shownOutgoing(
  outbox: readonly OutgoingMessage[],
  messages: readonly Message[],
  ownMemberId: string,
  atEnd: boolean,
): OutgoingMessage[] {
  const pending = pendingOutgoing(outbox, messages, ownMemberId);
  return atEnd ? pending : pending.filter((entry) => entry.status === "failed");
}
