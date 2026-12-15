import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const PINS_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/pins" satisfies keyof paths;

export const pinQueries = {
  // Newest pin first; pins reload it, changes to a listed message are written into it (sync.ts).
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
