import type { MentionPick } from "./mentions.ts";
import { readAccountValue, removeAccountValue, writeAccountValue } from "./storage.ts";

// What is in the composer, and which people or channels the person inserted there from a suggestion list: without the
// pick, a name would be plain text after a reload.
export interface Draft {
  text: string;
  picks: MentionPick[];
}

// Where a draft belongs: in the composer of a conversation or of a thread in it.
export type DraftPlace = string | { conversationId: string; threadRootId: string };

function draftKey(place: DraftPlace): `draft:${string}` {
  return typeof place === "string" ? `draft:${place}` : `draft:${place.conversationId}:${place.threadRootId}`;
}

const EMPTY: Draft = { text: "", picks: [] };

function isPick(value: unknown): value is MentionPick {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { kind, id, name } = value as Record<string, unknown>;
  return (kind === "member" || kind === "channel") && typeof id === "string" && typeof name === "string";
}

// One draft per composer, on the device and per account; it survives switching conversations and reloading. Up to M2
// this held the plain text; such an entry is still accepted.
export function readDraft(accountId: string, place: DraftPlace): Draft {
  const stored = readAccountValue(accountId, draftKey(place));
  if (stored === null) {
    return EMPTY;
  }
  try {
    const value: unknown = JSON.parse(stored);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const { text, picks } = value as Record<string, unknown>;
      if (typeof text === "string" && Array.isArray(picks)) {
        return { text, picks: picks.filter(isPick) };
      }
    }
  } catch {
    // Not JSON: the plain text of an older version.
  }
  return { text: stored, picks: [] };
}

// An empty field leaves no entry.
export function writeDraft(accountId: string, place: DraftPlace, draft: Draft): void {
  if (draft.text === "") {
    removeAccountValue(accountId, draftKey(place));
  } else {
    writeAccountValue(accountId, draftKey(place), JSON.stringify({ text: draft.text, picks: draft.picks }));
  }
}
