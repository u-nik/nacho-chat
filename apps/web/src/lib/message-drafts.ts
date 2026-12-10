import {
  type FieldMentions,
  type MentionPick,
  type MentionRange,
  NO_MENTIONS,
  pickText,
  placePicks,
} from "./mentions.ts";
import { readAccountValue, removeAccountValue, writeAccountValue } from "./storage.ts";

// What is in the composer, and where the names stand that the person inserted there from a suggestion list: without
// them, a name would be plain text after a reload.
export interface Draft {
  text: string;
  mentions: FieldMentions;
}

// Where a draft belongs: in the composer of a conversation or of a thread in it.
export type DraftPlace = string | { conversationId: string; threadRootId: string };

function draftKey(place: DraftPlace): `draft:${string}` {
  return typeof place === "string" ? `draft:${place}` : `draft:${place.conversationId}:${place.threadRootId}`;
}

const EMPTY: Draft = { text: "", mentions: NO_MENTIONS };

function isPick(value: unknown): value is MentionPick {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { kind, id, name } = value as Record<string, unknown>;
  return (
    (kind === "member" || kind === "channel" || kind === "group") && typeof id === "string" && typeof name === "string"
  );
}

// A range that still stands where it says in the text.
function isRangeIn(text: string, value: unknown): value is MentionRange {
  if (!isPick(value)) {
    return false;
  }
  const { at } = value as unknown as Record<string, unknown>;
  return typeof at === "number" && Number.isInteger(at) && at >= 0 && text.startsWith(pickText(value), at);
}

function rangesIn(text: string, value: unknown): MentionRange[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  return value
    .filter((entry): entry is MentionRange => isRangeIn(text, entry))
    .map(({ kind, id, name, at }) => ({ kind, id, name, at }))
    .sort((left, right) => left.at - right.at);
}

// One draft per composer, on the device and per account; it survives switching conversations and reloading. Up to M2
// this held the plain text, up to v0.14 only the picks without their places: they then stand at the names in the
// text, as that version read them. Both are still accepted.
export function readDraft(accountId: string, place: DraftPlace): Draft {
  const stored = readAccountValue(accountId, draftKey(place));
  if (stored === null) {
    return EMPTY;
  }
  try {
    const value: unknown = JSON.parse(stored);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const { text, picks, ranges } = value as Record<string, unknown>;
      if (typeof text === "string" && Array.isArray(picks)) {
        const known = picks.filter(isPick).map(({ kind, id, name }) => ({ kind, id, name }));
        return { text, mentions: { ranges: rangesIn(text, ranges) ?? placePicks(text, known), known } };
      }
    }
  } catch {
    // Not JSON: the plain text of an older version.
  }
  return { text: stored, mentions: NO_MENTIONS };
}

// An empty field leaves no entry. The picks stay next to the ranges: a page of the previous version reads them.
export function writeDraft(accountId: string, place: DraftPlace, draft: Draft): void {
  if (draft.text === "") {
    removeAccountValue(accountId, draftKey(place));
  } else {
    const { ranges, known } = draft.mentions;
    writeAccountValue(accountId, draftKey(place), JSON.stringify({ text: draft.text, picks: known, ranges }));
  }
}
