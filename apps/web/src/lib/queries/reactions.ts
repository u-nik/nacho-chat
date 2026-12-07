import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const REACTIONS_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/reactions" satisfies keyof paths;

export const reactionQueries = {
  // Who reacted to a message and how, page by page. The message itself carries the counts.
  members: (spaceId: string, conversationId: string, messageId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", REACTIONS_PATH, { params: { path: { spaceId, conversationId, messageId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(REACTIONS_PATH, {
          params: { path: { spaceId, conversationId, messageId }, query: cursorQuery(cursor) },
          signal,
        });
        return data;
      },
    ),
};

export const reactionKeys = {
  // Who reacted, for every message.
  all: () => ["get", REACTIONS_PATH] as const,
};
