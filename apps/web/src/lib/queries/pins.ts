import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const PINS_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/pins" satisfies keyof paths;

export const pinQueries = {
  // A conversation's pinned messages, newest pin first, page by page. Pin events and the person's own pinning reload it
  // (src/lib/queries/sync.ts); changes to a listed message are written into it.
  list: (spaceId: string, conversationId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", PINS_PATH, { params: { path: { spaceId, conversationId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(PINS_PATH, {
          params: { path: { spaceId, conversationId }, query: cursorQuery(cursor) },
          signal,
        });
        return data;
      },
    ),
};

export const pinKeys = {
  // The pins of every conversation.
  all: () => ["get", PINS_PATH] as const,
};
