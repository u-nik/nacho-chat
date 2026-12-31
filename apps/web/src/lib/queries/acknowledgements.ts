import type { QueryClient } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import type { AcknowledgementState } from "@/types";
import { reloadChanged } from "./changes";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const ACKNOWLEDGEMENTS_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/acknowledgements" satisfies keyof paths;

export const acknowledgementQueries = {
  // Who has acknowledged a message, or who has not, page by page. The message itself carries the number.
  members: (spaceId: string, conversationId: string, messageId: string, state: AcknowledgementState) =>
    cursorQueryOptions(
      $api.queryOptions("get", ACKNOWLEDGEMENTS_PATH, {
        params: { path: { spaceId, conversationId, messageId }, query: { state } },
      }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(ACKNOWLEDGEMENTS_PATH, {
          params: { path: { spaceId, conversationId, messageId }, query: { state, ...cursorQuery(cursor) } },
          signal,
        });
        return data;
      },
    ),
};

export const acknowledgementKeys = {
  // Who has acknowledged and who has not, for every message.
  all: () => ["get", ACKNOWLEDGEMENTS_PATH] as const,
  // The same for the messages of a conversation.
  in: (spaceId: string, conversationId: string) =>
    [...acknowledgementKeys.all(), { params: { path: { spaceId, conversationId } } }] as const,
};

// Somebody has acknowledged the message or taken that back: whoever has its lists open sees them change.
export function reloadAcknowledgements(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  messageId: string,
): void {
  for (const state of ["given", "missing"] as const) {
    const { queryKey } = acknowledgementQueries.members(spaceId, conversationId, messageId, state);
    if (queryClient.getQueryState(queryKey) !== undefined) {
      reloadChanged(queryClient, queryKey);
    }
  }
}
