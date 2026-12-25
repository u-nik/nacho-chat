import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { withMark, withoutMark, withoutSaved, withSaved } from "@/lib/saved";
import type { SavedMessage } from "@/types";
import { reloadAfterFetch, writeKeepingStale } from "./changes";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const LIST_PATH = "/api/v1/spaces/{spaceId}/saved-messages" satisfies keyof paths;
const MARKS_PATH = "/api/v1/spaces/{spaceId}/saved-message-marks" satisfies keyof paths;

export const savedQueries = {
  // The person's saved messages in the Space with what they say, the latest saved first; `due`: only those whose
  // reminder has come up.
  list: (spaceId: string, due: boolean) =>
    cursorQueryOptions(
      $api.queryOptions("get", LIST_PATH, { params: { path: { spaceId }, query: filter(due) } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(LIST_PATH, {
          params: { path: { spaceId }, query: { ...filter(due), ...cursorQuery(cursor) } },
          signal,
        });
        return data;
      },
    ),
  // All entries without their messages: for the marks in the history, the menu of a message and the counter in the
  // sidebar. The server keeps at most `savedMessagesPerMember` of them.
  marks: (spaceId: string) =>
    queryOptions({
      ...$api.queryOptions("get", MARKS_PATH, { params: { path: { spaceId } } }),
      // Events keep it current (src/lib/realtime); it reloads after an interruption, not after a time.
      staleTime: Number.POSITIVE_INFINITY,
    }),
};

function filter(due: boolean): { due?: true } {
  return due ? { due } : {};
}

export const savedKeys = {
  // The lists of every Space.
  lists: () => ["get", LIST_PATH] as const,
  listsOf: (spaceId: string) => ["get", LIST_PATH, { params: { path: { spaceId } } }] as const,
};

// The person's saved messages in the Space have changed, perhaps on another device: what shows them reloads. A fetch in
// flight may answer with what was there before: the reload then follows it, also after a first one, which a reload of
// its own would only join.
export function reloadSaved(queryClient: QueryClient, spaceId: string): void {
  const { queryKey: marks } = savedQueries.marks(spaceId);
  const lists = [false, true].map((due) => savedQueries.list(spaceId, due).queryKey);
  for (const queryKey of [marks, ...lists]) {
    if (queryClient.getQueryState(queryKey)?.fetchStatus === "idle") {
      void queryClient.invalidateQueries({ queryKey, exact: true });
    } else {
      reloadAfterFetch(queryClient, queryKey);
    }
  }
}

// The entry the server answered with, wherever the cache shows it.
export function adoptSaved(queryClient: QueryClient, spaceId: string, saved: SavedMessage): void {
  const marks = savedQueries.marks(spaceId).queryKey;
  writeKeepingStale(queryClient, marks, () => queryClient.setQueryData(marks, (list) => withMark(list, saved)));
  reloadAfterFetch(queryClient, marks);
  for (const due of [false, true]) {
    const list = savedQueries.list(spaceId, due).queryKey;
    writeKeepingStale(queryClient, list, () => queryClient.setQueryData(list, (pages) => withSaved(pages, saved, due)));
    reloadAfterFetch(queryClient, list);
  }
}

// The entry of a message is gone.
export function dropSaved(queryClient: QueryClient, spaceId: string, messageId: string): void {
  const marks = savedQueries.marks(spaceId).queryKey;
  writeKeepingStale(queryClient, marks, () => queryClient.setQueryData(marks, (list) => withoutMark(list, messageId)));
  reloadAfterFetch(queryClient, marks);
  for (const due of [false, true]) {
    const list = savedQueries.list(spaceId, due).queryKey;
    writeKeepingStale(queryClient, list, () =>
      queryClient.setQueryData(list, (pages) => withoutSaved(pages, messageId)),
    );
    reloadAfterFetch(queryClient, list);
  }
}
