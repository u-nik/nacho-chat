import { LIMITS } from "../constants/limits.ts";
import type { SavedDraft } from "../types";
import {
  type FieldMentions,
  type MentionPick,
  type MentionRange,
  NO_MENTIONS,
  pickText,
  placePicks,
  replacedMentions,
} from "./mentions.ts";
import {
  accountStorageKey,
  accountValues,
  readAccountValue,
  removeAccountValue,
  writeAccountValue,
} from "./storage.ts";

// What is in the composer, and where the names stand that the person inserted there from a suggestion list: without
// them, a name would be plain text after a reload.
export interface Draft {
  text: string;
  mentions: FieldMentions;
}

// Where a draft belongs: in the composer of a conversation or of a thread in it.
export interface DraftPlace {
  conversationId: string;
  threadRootId: string | null;
}

// A draft as this device holds it, next to the server's (draft-sync.ts).
export interface DeviceDraft extends Draft {
  // null: a version before drafts were on the server wrote it, and did not say.
  spaceId: string | null;
  // The state on the server that it goes on from; null: there was none.
  version: string | null;
  // When it was last changed, by the clock of this device, in milliseconds.
  changedAt: number;
  // The server has it as it is here, or the later change of another device instead.
  saved: boolean;
  // How many files wait with it, and whether they are attached on this device.
  files: number;
  ownFiles: boolean;
}

export const EMPTY_DRAFT: Draft = { text: "", mentions: NO_MENTIONS };

// The place as one word, the same as that of its attachments (attachmentPlace).
export function placeKey({ conversationId, threadRootId }: DraftPlace): string {
  return threadRootId === null ? conversationId : `${conversationId}:${threadRootId}`;
}

export function placeOf(key: string): DraftPlace {
  const [conversationId = key, threadRootId = null] = key.split(":");
  return { conversationId, threadRootId };
}

const KEY_PREFIX = "draft:";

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

function readDraft(stored: string): DeviceDraft {
  const unknown = { spaceId: null, version: null, changedAt: 0, saved: false, files: 0, ownFiles: false };
  try {
    const value: unknown = JSON.parse(stored);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const { text, picks, ranges, space, version, changedAt, saved, files, ownFiles } = value as Record<
        string,
        unknown
      >;
      if (typeof text === "string" && Array.isArray(picks)) {
        const known = picks.filter(isPick).map(({ kind, id, name }) => ({ kind, id, name }));
        const draft = { text, mentions: { ranges: rangesIn(text, ranges) ?? placePicks(text, known), known } };
        if (typeof space !== "string") {
          return { ...draft, ...unknown };
        }
        return {
          ...draft,
          spaceId: space,
          version: typeof version === "string" ? version : null,
          changedAt: typeof changedAt === "number" && Number.isFinite(changedAt) ? changedAt : 0,
          saved: saved === true,
          files: typeof files === "number" && Number.isInteger(files) && files > 0 ? files : 0,
          ownFiles: ownFiles === true,
        };
      }
    }
  } catch {
    // Not JSON: the plain text of an older version.
  }
  return { text: stored, mentions: NO_MENTIONS, ...unknown };
}

// The drafts on this device, one per composer and per account, by their place; they survive switching conversations and
// reloading. Up to M2 this held the plain text, up to v0.14 only the picks without their places: they then stand at the
// names in the text, as that version read them. As long as the server knew no drafts (before issue 264), it did not say
// which Space one is in. All are still accepted.
export function deviceDrafts(accountId: string): Map<string, DeviceDraft> {
  const drafts = new Map<string, DeviceDraft>();
  for (const [key, stored] of accountValues(accountId, KEY_PREFIX)) {
    drafts.set(key, readDraft(stored));
  }
  return drafts;
}

export function deviceDraft(accountId: string, key: string): DeviceDraft | null {
  const stored = readAccountValue(accountId, `${KEY_PREFIX}${key}`);
  return stored === null ? null : readDraft(stored);
}

// The picks stay next to the ranges: a page of the previous version reads them.
export function writeDeviceDraft(accountId: string, key: string, draft: DeviceDraft | null): void {
  if (draft === null) {
    removeAccountValue(accountId, `${KEY_PREFIX}${key}`);
    return;
  }
  const { text, mentions, spaceId, ...state } = draft;
  const stored = { text, picks: mentions.known, ranges: mentions.ranges, space: spaceId, ...state };
  writeAccountValue(accountId, `${KEY_PREFIX}${key}`, JSON.stringify(stored));
}

// The place whose draft another tab has changed, from the key in its `storage` event; null for any other key.
export function changedPlace(accountId: string, storageKey: string): string | null {
  const prefix = accountStorageKey(accountId, KEY_PREFIX);
  return storageKey.startsWith(prefix) ? storageKey.slice(prefix.length) : null;
}

// The draft of the server as a composer shows it. A name that does not stand where it says is plain text.
export function draftOf(saved: SavedDraft): Draft {
  const ranges = rangesIn(saved.text, saved.mentions) ?? [];
  return { text: saved.text, mentions: replacedMentions(NO_MENTIONS, ranges) };
}

// What the server keeps of a composer: the text as it is, and whom its names mean. Beyond the limit, a name is text on
// the other devices.
export function savedContent(draft: Draft): Pick<SavedDraft, "text" | "mentions"> {
  return {
    text: draft.text,
    mentions: draft.mentions.ranges
      .slice(0, LIMITS.mentionsPerDraft)
      .map(({ kind, id, name, at }) => ({ kind, id, name, at })),
  };
}

export function sameDraft(left: Draft, right: Draft): boolean {
  const { ranges } = left.mentions;
  const others = right.mentions.ranges;
  return (
    left.text === right.text &&
    ranges.length === others.length &&
    ranges.every((range, index) => {
      const other = others[index];
      return range.kind === other?.kind && range.id === other.id && range.name === other.name && range.at === other.at;
    })
  );
}

// The list with what the server has of a place now; null: nothing. The other drafts keep their order.
export function withDraft(list: readonly SavedDraft[], key: string, saved: SavedDraft | null): SavedDraft[] {
  if (saved === null) {
    return list.filter((entry) => placeKey(entry) !== key);
  }
  const known = list.some((entry) => placeKey(entry) === key);
  return known ? list.map((entry) => (placeKey(entry) === key ? saved : entry)) : [...list, saved];
}
