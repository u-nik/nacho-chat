import { LIMITS } from "../constants/limits.ts";
import { type FileProblem, fileProblem } from "./files.ts";
import { placeKey } from "./message-drafts.ts";

// A file attached to the composer that does not belong to a message yet.
export interface PendingAttachment {
  // The ID in the client: the server's ID exists only once the file is registered.
  localId: string;
  name: string;
  size: number;
  // "blocked": the virus scan found malware in it before it was sent.
  status: "uploading" | "ready" | "failed" | "blocked";
  // The share of the content that has arrived in object storage, from 0 to 1.
  progress: number;
  fileId: string | null;
  // Why the upload failed; null while it runs or once it has succeeded.
  error: unknown;
}

// What is attached to a message that is on its way.
export interface OutgoingAttachment {
  id: string;
  name: string;
  size: number;
}

export type RefusalReason = FileProblem | "too_many" | "text_only";

export interface Refusal {
  name: string;
  reason: RefusalReason;
}

export interface Offer<T> {
  accepted: T[];
  refused: Refusal[];
}

// Where files are attached: on the composer of a conversation or of a thread in it. `key` separates the composers.
export interface AttachmentPlace {
  key: string;
  spaceId: string;
  conversationId: string;
  inThread: boolean;
}

export function attachmentPlace(spaceId: string, conversationId: string, threadRootId: string | null): AttachmentPlace {
  const inThread = threadRootId !== null;
  return { key: placeKey({ conversationId, threadRootId }), spaceId, conversationId, inThread };
}

// The files on a composer.
export interface PlacedAttachments extends AttachmentPlace {
  items: PendingAttachment[];
}

// The composers without those that `gone` names, plus the files that drop out with them.
export function placesWithout(
  places: Readonly<Record<string, PlacedAttachments>>,
  gone: ReadonlySet<string>,
): { places: Record<string, PlacedAttachments>; dropped: PendingAttachment[] } {
  const kept: Record<string, PlacedAttachments> = {};
  const dropped: PendingAttachment[] = [];
  for (const [key, place] of Object.entries(places)) {
    if (gone.has(key)) {
      dropped.push(...place.items);
    } else {
      kept[key] = place;
    }
  }
  return { places: kept, dropped };
}

// Which of the offered files the composer accepts when it already holds `count`. Only what the server would also reject
// is refused: empty files, files that are too large, everything beyond the maximum per message, and any file for a
// message that deletes itself (`textOnly`).
export function sortOffer<T extends { name: string; size: number }>(
  count: number,
  files: readonly T[],
  textOnly = false,
): Offer<T> {
  if (textOnly) {
    return { accepted: [], refused: files.map((file) => ({ name: file.name, reason: "text_only" })) };
  }
  const offer: Offer<T> = { accepted: [], refused: [] };
  for (const file of files) {
    const problem = fileProblem(file.size);
    if (problem !== null) {
      offer.refused.push({ name: file.name, reason: problem });
    } else if (count + offer.accepted.length >= LIMITS.attachmentsPerMessage) {
      offer.refused.push({ name: file.name, reason: "too_many" });
    } else {
      offer.accepted.push(file);
    }
  }
  return offer;
}

export function started(localId: string, file: { name: string; size: number }): PendingAttachment {
  return { localId, name: file.name, size: file.size, status: "uploading", progress: 0, fileId: null, error: null };
}

function changed(
  list: readonly PendingAttachment[],
  localId: string,
  change: (entry: PendingAttachment) => PendingAttachment,
): PendingAttachment[] {
  return list.map((entry) => (entry.localId === localId ? change(entry) : entry));
}

// The server knows the file now; its content is on its way.
export function withFileId(list: readonly PendingAttachment[], localId: string, fileId: string): PendingAttachment[] {
  return changed(list, localId, (entry) => ({ ...entry, fileId }));
}

// Progress only moves forward and only while uploading: a late report changes nothing anymore.
export function withProgress(list: readonly PendingAttachment[], localId: string, share: number): PendingAttachment[] {
  return changed(list, localId, (entry) =>
    entry.status === "uploading"
      ? { ...entry, progress: Math.max(entry.progress, Math.min(Math.max(share, 0), 1)) }
      : entry,
  );
}

// The event for the block can arrive before the response to the confirmation: whatever is blocked stays blocked.
export function withReady(list: readonly PendingAttachment[], localId: string): PendingAttachment[] {
  return changed(list, localId, (entry) =>
    entry.status === "blocked" ? entry : { ...entry, status: "ready", progress: 1, error: null },
  );
}

export function withFailure(list: readonly PendingAttachment[], localId: string, error: unknown): PendingAttachment[] {
  return changed(list, localId, (entry) => ({ ...entry, status: "failed", error }));
}

// A retry starts from scratch, as a new file on the server.
export function withRetry(list: readonly PendingAttachment[], localId: string): PendingAttachment[] {
  return changed(list, localId, (entry) => ({ ...entry, status: "uploading", progress: 0, fileId: null, error: null }));
}

export function withoutAttachment(list: readonly PendingAttachment[], localId: string): PendingAttachment[] {
  return list.filter((entry) => entry.localId !== localId);
}

// The composers after the virus scan has blocked this file; the same ones if it is not attached to any.
export function placesWithBlocked(
  places: Readonly<Record<string, PlacedAttachments>>,
  fileId: string,
): Readonly<Record<string, PlacedAttachments>> {
  let next: Readonly<Record<string, PlacedAttachments>> = places;
  for (const [key, place] of Object.entries(places)) {
    if (place.items.some((entry) => entry.fileId === fileId)) {
      const items = place.items.map(
        (entry): PendingAttachment =>
          entry.fileId === fileId ? { ...entry, status: "blocked", progress: 1, error: null } : entry,
      );
      next = { ...next, [key]: { ...place, items } };
    }
  }
  return next;
}

// The uploaded files on the composers that still count as ready: if a `file.blocked` fell into a dropped connection,
// nobody would otherwise know that one of them is blocked.
export function readyFiles(places: Readonly<Record<string, PlacedAttachments>>): { spaceId: string; fileId: string }[] {
  return Object.values(places).flatMap(({ spaceId, items }) =>
    items.flatMap((entry) =>
      entry.status === "ready" && entry.fileId !== null ? [{ spaceId, fileId: entry.fileId }] : [],
    ),
  );
}

// Whether a message with these files can go out: each one is uploaded. A failed one holds the message up until the
// person retries or removes it, so that no message goes out without the file it was meant to carry; a blocked one until
// it is removed, so that nobody else gets to see it.
export function allReady(list: readonly PendingAttachment[]): boolean {
  return list.every((entry) => entry.status === "ready");
}

// What goes to the message, in the order the files were attached.
export function outgoingAttachments(list: readonly PendingAttachment[]): OutgoingAttachment[] {
  return list.flatMap((entry) =>
    entry.status === "ready" && entry.fileId !== null ? [{ id: entry.fileId, name: entry.name, size: entry.size }] : [],
  );
}
