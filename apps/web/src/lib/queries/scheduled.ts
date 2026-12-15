import { queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import { collectPages } from "@/lib/lists";
import type { ScheduledMessageList } from "@/types";
import { cursorQuery } from "./cursor";

const LIST_PATH = "/api/v1/spaces/{spaceId}/scheduled-messages" satisfies keyof paths;

// The view, the counter in the sidebar and the notice at the composer all count the whole list; the cache therefore
// holds it whole, not its pages. The server keeps at most `scheduledMessagesPerMember` per member, usually one page.
async function fetchScheduled(spaceId: string, signal: AbortSignal): Promise<ScheduledMessageList> {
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
  return { items, nextCursor: null };
}

export const scheduledQueries = {
  // The person's own scheduled messages in the Space, pending and failed, the next one due first.
  list: (spaceId: string) =>
    queryOptions({
      queryKey: [...scheduledKeys.lists(), spaceId] as const,
      queryFn: ({ signal }) => fetchScheduled(spaceId, signal),
      // Events keep it current (src/lib/realtime); it reloads after an interruption, not after a time.
      staleTime: Number.POSITIVE_INFINITY,
    }),
};

export const scheduledKeys = {
  // The lists of all Spaces. The Space is the next part of a list's key; watchScheduledFailures reads it there.
  lists: () => ["scheduled-messages"] as const,
};
