import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const REACTIONS_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/reactions" satisfies keyof paths;

export const reactionQueries = {
  // Wer auf eine Nachricht wie reagiert hat, seitenweise. Die Zähler selbst trägt die Nachricht.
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
  // Wer reagiert hat, zu jeder Nachricht.
  all: () => ["get", REACTIONS_PATH] as const,
};
