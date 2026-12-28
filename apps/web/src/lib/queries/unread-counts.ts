import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { UNREAD_CHECK_PACE_MS, UNREAD_OVERLAP_MS, UNREAD_RELOAD_PACE_MS } from "../../constants/chat.ts";
import type { components } from "../api/schema";
import { spaceMentions, spaceUnread, withSpaceUnread } from "../conversations.ts";
import { fetchSettled, reloadAfterFetch } from "./changes.ts";

type UnreadCounts = components["schemas"]["UnreadCounts"];

// The counters of the Spaces (`counts` is their key): written by hand between two answers of the server, and asked for
// again where only the server knows them.

// Writes the counters by hand. `dataUpdatedAt` goes on saying when the server last answered: countUnread asks for it.
// `message`: because of somebody else's new message. In a busy Space these do not end, so the request that follows a
// fetch in flight keeps a distance; any other change is corrected right after it.
export function writeUnread(
  queryClient: QueryClient,
  counts: QueryKey,
  change: (current: UnreadCounts | undefined) => UnreadCounts | undefined,
  { message = false }: { message?: boolean } = {},
): void {
  const before = queryClient.getQueryState(counts);
  queryClient.setQueryData<UnreadCounts>(counts, change, { updatedAt: before?.dataUpdatedAt ?? 0 });
  // The answer of a fetch in flight overwrites what was just written, perhaps with an older state.
  if (!message) {
    reloadAfterFetch(queryClient, counts);
  } else if (before !== undefined && before.fetchStatus !== "idle") {
    void fetchSettled(queryClient, counts).then(() => checkUnread(queryClient, counts, 0));
  }
}

// Counts a new message in place. The server stores a message before it tells of it: an answer that has just arrived may
// include this one already, and nothing in the two says so. Then the server is asked again.
export function countUnread(queryClient: QueryClient, counts: QueryKey, spaceId: string, mentions: number): void {
  const before = queryClient.getQueryState(counts);
  writeUnread(
    queryClient,
    counts,
    (current) =>
      withSpaceUnread(current, spaceId, spaceUnread(current, spaceId) + 1, spaceMentions(current, spaceId) + mentions),
    { message: true },
  );
  if (before?.fetchStatus === "idle" && Date.now() - before.dataUpdatedAt < UNREAD_OVERLAP_MS) {
    // A message reaches everybody in a channel at the same moment: each browser asks after its own delay.
    checkUnread(queryClient, counts, UNREAD_RELOAD_PACE_MS * (0.5 + Math.random() / 2));
  }
}

// The reload that is due; `check`: it corrects what the page counted itself.
let pending: { due: number; check: boolean; timer: ReturnType<typeof setTimeout> } | null = null;
let nextCheckAt = 0;

// During a check, or right after its answer, the next message may arrive and call for another one: in a busy Space they
// would follow one another without end, so they keep a distance.
function checkUnread(queryClient: QueryClient, counts: QueryKey, delay: number): void {
  reloadAt(queryClient, counts, Math.max(Date.now() + delay, nextCheckAt), true);
}

// Asks for the counters again shortly, once for everything that arrives until then.
export function reloadUnreadPaced(queryClient: QueryClient, counts: QueryKey): void {
  reloadAt(queryClient, counts, Date.now() + UNREAD_RELOAD_PACE_MS, false);
}

// One reload serves everybody who waits for one, at the earliest of their times.
function reloadAt(queryClient: QueryClient, counts: QueryKey, at: number, forCheck: boolean): void {
  const due = Math.min(at, pending?.due ?? at);
  const check = forCheck || pending?.check === true;
  clearTimeout(pending?.timer);
  const timer = setTimeout(() => {
    pending = null;
    if (check) {
      nextCheckAt = Date.now() + UNREAD_CHECK_PACE_MS;
    }
    void queryClient.invalidateQueries({ queryKey: counts, exact: true });
  }, due - Date.now());
  pending = { due, check, timer };
}
