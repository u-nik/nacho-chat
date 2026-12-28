import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { UNREAD_CHECK_PACE_MS, UNREAD_OVERLAP_MS, UNREAD_RELOAD_PACE_MS } from "../../constants/chat.ts";
import type { components } from "../api/schema";
import { spaceMentions, spaceUnread, withSpaceUnread } from "../conversations.ts";
import { reloadAfterFetch } from "./changes.ts";

type UnreadCounts = components["schemas"]["UnreadCounts"];

// The counters of the Spaces (`counts` is their key): written by hand between two answers of the server, and asked for
// again where only the server knows them.

// Writes the counters by hand. `dataUpdatedAt` goes on saying when the server last answered: countUnread asks for it.
export function writeUnread(
  queryClient: QueryClient,
  counts: QueryKey,
  change: (current: UnreadCounts | undefined) => UnreadCounts | undefined,
): void {
  const updatedAt = queryClient.getQueryState(counts)?.dataUpdatedAt ?? 0;
  queryClient.setQueryData<UnreadCounts>(counts, change, { updatedAt });
  reloadAfterFetch(queryClient, counts);
}

// Counts a new message in place. The server stores a message before it tells of it: an answer that has just arrived may
// include this one already, and nothing in the two says so. Then the server is asked again.
export function countUnread(queryClient: QueryClient, counts: QueryKey, spaceId: string, mentions: number): void {
  const before = queryClient.getQueryState(counts);
  writeUnread(queryClient, counts, (current) =>
    withSpaceUnread(current, spaceId, spaceUnread(current, spaceId) + 1, spaceMentions(current, spaceId) + mentions),
  );
  // A fetch in flight is followed by another one as it is (writeUnread).
  if (before?.fetchStatus === "idle" && Date.now() - before.dataUpdatedAt < UNREAD_OVERLAP_MS) {
    checkUnread(queryClient, counts);
  }
}

let reload: { due: number; timer: ReturnType<typeof setTimeout> } | null = null;
let nextCheckAt = 0;

// The answer to a check may include a message as well that has yet to be heard of, which calls for the next check: in a
// busy Space they would follow one another without end, so they keep a distance.
function checkUnread(queryClient: QueryClient, counts: QueryKey): void {
  const due = Math.max(Date.now() + UNREAD_RELOAD_PACE_MS, nextCheckAt);
  if (reloadUnreadAt(queryClient, counts, due)) {
    nextCheckAt = due + UNREAD_CHECK_PACE_MS;
  }
}

// Asks for the counters again shortly, once for everything that arrives until then.
export function reloadUnreadPaced(queryClient: QueryClient, counts: QueryKey): void {
  reloadUnreadAt(queryClient, counts, Date.now() + UNREAD_RELOAD_PACE_MS);
}

// Whether the reload is a new one: one that is due earlier serves as well.
function reloadUnreadAt(queryClient: QueryClient, counts: QueryKey, due: number): boolean {
  if (reload !== null) {
    if (reload.due <= due) {
      return false;
    }
    clearTimeout(reload.timer);
  }
  const timer = setTimeout(() => {
    reload = null;
    void queryClient.invalidateQueries({ queryKey: counts, exact: true });
  }, due - Date.now());
  reload = { due, timer };
  return true;
}
