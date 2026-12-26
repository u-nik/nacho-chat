import { type InfiniteData, type QueryClient, queryOptions } from "@tanstack/react-query";
import { ACTIVITY_RELOAD_PACE_MS } from "@/constants/chat";
import { type ActivityFilter, activityQuery, withActivityMessage, withVisit } from "@/lib/activity";
import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import type { ActivityList, Message } from "@/types";
import { reloadAfterFetch, reloadShownOrDrop, writeKeepingStale } from "./changes";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const LIST_PATH = "/api/v1/spaces/{spaceId}/activity" satisfies keyof paths;
const UNREAD_PATH = "/api/v1/spaces/{spaceId}/activity/unread" satisfies keyof paths;

export const activityQueries = {
  // What concerned the person in the Space in the last 30 days, the latest first.
  list: (spaceId: string, filter: ActivityFilter) =>
    cursorQueryOptions(
      $api.queryOptions("get", LIST_PATH, { params: { path: { spaceId }, query: activityQuery(filter) } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(LIST_PATH, {
          params: { path: { spaceId }, query: { ...activityQuery(filter), ...cursorQuery(cursor) } },
          signal,
        });
        return data;
      },
    ),
  // How many of the mentions in it are unread, for the counter in the sidebar.
  unread: (spaceId: string) =>
    queryOptions({
      ...$api.queryOptions("get", UNREAD_PATH, { params: { path: { spaceId } } }),
      // Events keep it current (src/lib/realtime); it reloads after an interruption, not after a time.
      staleTime: Number.POSITIVE_INFINITY,
    }),
};

function listsOf(queryClient: QueryClient, spaceId: string) {
  return queryClient
    .getQueryCache()
    .findAll({ queryKey: ["get", LIST_PATH, { params: { path: { spaceId } } }] })
    .map((query) => query.queryKey);
}

// The Spaces whose activity reloads shortly, and whether their counter does as well.
const due = new Map<string, boolean>();

// Something in the activity of the Space may be different: what shows it reloads, once for everything that arrives until
// then. The delay is a different one in every browser, because a mention of everybody reaches all of them at once.
// `mentions`: also the counter; nothing else changes it.
export function reloadActivitySoon(
  queryClient: QueryClient,
  spaceId: string,
  { mentions }: { mentions: boolean },
): void {
  const scheduled = due.get(spaceId);
  due.set(spaceId, mentions || scheduled === true);
  if (scheduled !== undefined) {
    return;
  }
  setTimeout(
    () => {
      const counted = due.get(spaceId) === true;
      due.delete(spaceId);
      const keys = listsOf(queryClient, spaceId);
      for (const queryKey of counted ? [activityQueries.unread(spaceId).queryKey, ...keys] : keys) {
        if (queryClient.getQueryState(queryKey)?.fetchStatus === "idle") {
          void queryClient.invalidateQueries({ queryKey, exact: true });
        } else {
          // Its answer may be from before the change.
          reloadAfterFetch(queryClient, queryKey);
        }
      }
    },
    ACTIVITY_RELOAD_PACE_MS * (0.5 + Math.random() / 2),
  );
}

// What the activity of every Space shows is out of date, because nobody heard what happened for a while: what is in view
// reloads, the rest loads when it is shown again.
export function catchUpActivity(queryClient: QueryClient): void {
  for (const path of [LIST_PATH, UNREAD_PATH]) {
    for (const query of queryClient.getQueryCache().findAll({ queryKey: ["get", path] })) {
      reloadShownOrDrop(queryClient, query.queryKey);
    }
  }
}

// Something was read or taken back that may have been a mention: the counter can only have become smaller, so it reloads
// only while it counts something, or may be about to.
export function mentionsMayBeGone(queryClient: QueryClient, spaceId: string): boolean {
  const state = queryClient.getQueryState(activityQueries.unread(spaceId).queryKey);
  return state !== undefined && (state.data?.mentionCount !== 0 || state.fetchStatus !== "idle" || due.has(spaceId));
}

// A changed message, wherever the activity lists it.
export function applyActivityMessage(queryClient: QueryClient, spaceId: string, message: Message): void {
  for (const queryKey of listsOf(queryClient, spaceId)) {
    const listed = queryClient.getQueryData<InfiniteData<ActivityList>>(queryKey);
    const next = withActivityMessage(listed, message);
    if (next !== undefined && next !== listed) {
      writeKeepingStale(queryClient, queryKey, () => queryClient.setQueryData(queryKey, next));
      reloadAfterFetch(queryClient, queryKey);
    }
  }
}

// Up to where the person has seen the activity of the Space, as the server answered it.
export function adoptVisit(queryClient: QueryClient, spaceId: string, at: string): void {
  for (const queryKey of listsOf(queryClient, spaceId)) {
    writeKeepingStale(queryClient, queryKey, () =>
      queryClient.setQueryData<InfiniteData<ActivityList>>(queryKey, (list) => withVisit(list, at)),
    );
  }
}
