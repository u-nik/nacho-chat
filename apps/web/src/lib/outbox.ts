import type { ReadableSeconds } from "../constants/self-deleting.ts";
import type { components } from "./api/schema";
import type { OutgoingAttachment } from "./attachments.ts";
import { type MessageMarks, NO_MARKS } from "./priority.ts";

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
  // The groups the text mentions, with the handle from the composer.
  groupMentions: OutgoingGroupMention[];
  // The emoji of the Space the text shows, from the Space's list.
  customEmoji: OutgoingCustomEmoji[];
  // The files that go out with it: already uploaded, with the server's ID.
  attachments: OutgoingAttachment[];
  // The reply also goes to the conversation, not only into its thread.
  alsoInConversation: boolean;
  // The message deletes itself: for how long whoever opens it can read it. null: an ordinary message.
  selfDeleting: ReadableSeconds | null;
  // Its priority and whether it asks everybody to acknowledge it.
  marks: MessageMarks;
  // What the last attempt failed on; null while it is running.
  error: unknown;
}

export interface OutgoingMention {
  id: string;
  name: string;
}

export interface OutgoingGroupMention {
  id: string;
  handle: string;
}

export interface OutgoingCustomEmoji {
  id: string;
  name: string;
  imageUrl: string;
  animationUrl?: string | null;
}

export function queued(
  outbox: readonly OutgoingMessage[],
  clientId: string,
  body: string,
  now: Date,
  mentions: readonly OutgoingMention[] = [],
  mentionsAll = false,
  attachments: readonly OutgoingAttachment[] = [],
  groupMentions: readonly OutgoingGroupMention[] = [],
  customEmoji: readonly OutgoingCustomEmoji[] = [],
  alsoInConversation = false,
  selfDeleting: ReadableSeconds | null = null,
  marks: MessageMarks = NO_MARKS,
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
      groupMentions: [...groupMentions],
      customEmoji: [...customEmoji],
      attachments: [...attachments],
      alsoInConversation,
      selfDeleting,
      marks,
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
