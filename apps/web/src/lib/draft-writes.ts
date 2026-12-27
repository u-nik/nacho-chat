import type { SavedDraft } from "../types";
import { withDraft } from "./message-drafts.ts";

// What this tab has saved or deleted, by Space and place, in the order it did: a list whose fetch began before does not
// know of it yet.
export interface DraftWrites {
  count: number;
  latest: Map<string, { nth: number; spaceId: string; key: string; saved: SavedDraft | null }>;
}

export function noWrites(): DraftWrites {
  return { count: 0, latest: new Map() };
}

// `saved`: what the server has of the place now; null: nothing.
export function noteWrite(writes: DraftWrites, spaceId: string, key: string, saved: SavedDraft | null): void {
  writes.count += 1;
  writes.latest.set(`${spaceId} ${key}`, { nth: writes.count, spaceId, key, saved });
}

// The Space's list as it was fetched, with what this tab has written since; `before`: how many writes there were when
// the fetch began.
export function withWritesSince(
  writes: DraftWrites,
  before: number,
  spaceId: string,
  fetched: readonly SavedDraft[],
): SavedDraft[] {
  return [...writes.latest.values()]
    .filter((write) => write.nth > before && write.spaceId === spaceId)
    .reduce((list, write) => withDraft(list, write.key, write.saved), [...fetched]);
}
