import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import { type DraftWrites, noteWrite, noWrites, withWritesSince } from "@/lib/draft-writes";
import { collectPages } from "@/lib/lists";
import { withDraft } from "@/lib/message-drafts";
import { isInUse } from "@/lib/spaces";
import type { SavedDraft, SavedDraftList } from "@/types";
import { reloadAfterFetch, writeKeepingStale } from "./changes";
import { cursorQuery } from "./cursor";
import { loadSpaceBySlug } from "./spaces";

const LIST_PATH = "/api/v1/spaces/{spaceId}/drafts" satisfies keyof paths;

const ownWrites = new WeakMap<QueryClient, DraftWrites>();

function writesOf(queryClient: QueryClient): DraftWrites {
  let writes = ownWrites.get(queryClient);
  if (writes === undefined) {
    writes = noWrites();
    ownWrites.set(queryClient, writes);
  }
  return writes;
}

// The composers, the sidebar and the overview need all of them; the cache therefore holds the whole list, not its pages.
async function fetchDrafts(queryClient: QueryClient, spaceId: string, signal: AbortSignal): Promise<SavedDraftList> {
  const writes = writesOf(queryClient);
  const before = writes.count;
  const items = await collectPages(async (cursor) => {
    const { data } = await api.GET(LIST_PATH, {
      params: { path: { spaceId }, query: { ...cursorQuery(cursor), limit: LIMITS.pageSizeMax } },
      signal,
    });
    if (data === undefined) {
      throw clientError("unknown", "Response without body");
    }
    return data;
  });
  return { items: withWritesSince(writes, before, spaceId, items), nextCursor: null };
}

export const draftQueries = {
  // The person's own drafts in the Space, as the server has them. What a composer shows comes from the draft sync
  // (draft-store.ts), which also knows what is on this device only.
  list: (spaceId: string) =>
    queryOptions({
      queryKey: [...draftKeys.lists(), spaceId] as const,
      queryFn: ({ client, signal }) => fetchDrafts(client, spaceId, signal),
      // Events keep it current (src/lib/realtime); it reloads after an interruption, not after a time.
      staleTime: Number.POSITIVE_INFINITY,
      // Without a connection it fails instead of waiting for one: a conversation opens without it (loadDrafts), and the
      // draft sync tries again.
      networkMode: "always",
      refetchOnReconnect: true,
    }),
};

// For loaders: the drafts of the Space, unless they are there and current. In a Space that nobody was showing, they may
// have changed since: nobody is to go on from a text that another device has replaced. Without a connection or a server
// that knows drafts, the way goes on without them.
export async function loadDrafts(queryClient: QueryClient, slug: string): Promise<void> {
  const space = await loadSpaceBySlug(queryClient, slug);
  if (space === null || !isInUse(space)) {
    return;
  }
  await queryClient.prefetchQuery({ ...draftQueries.list(space.id), retry: false });
}

// The list may be out of date: the shown Space reloads it (useKeepDrafts), after a fetch in flight, whose answer may be
// from before. That of another Space loads when it is opened (loadDrafts).
export function reloadDrafts(queryClient: QueryClient, spaceId: string): void {
  const { queryKey } = draftQueries.list(spaceId);
  if (queryClient.isFetching({ queryKey, exact: true }) > 0) {
    reloadAfterFetch(queryClient, queryKey);
  } else {
    void queryClient.invalidateQueries({ queryKey, exact: true });
  }
}

export const draftKeys = {
  // The lists of all Spaces. The Space is the next part of a list's key; the draft sync reads it there.
  lists: () => ["drafts"] as const,
};

// Writes what the server has of a place now into the list, null for nothing. A list that is loading may be from before:
// it gets the same, and loads once more after that.
export function writeSavedDraft(
  queryClient: QueryClient,
  spaceId: string,
  key: string,
  saved: SavedDraft | null,
): void {
  noteWrite(writesOf(queryClient), spaceId, key, saved);
  const { queryKey } = draftQueries.list(spaceId);
  writeKeepingStale(queryClient, queryKey, () =>
    queryClient.setQueryData(queryKey, (list) =>
      list === undefined ? list : { ...list, items: withDraft(list.items, key, saved) },
    ),
  );
  reloadAfterFetch(queryClient, queryKey);
}
