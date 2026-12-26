import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { clientError, hasErrorCode } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import type { ConversationLinkList } from "@/types";

const LIST_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/links" satisfies keyof paths;

export const conversationLinkKeys = {
  all: () => ["conversation-links"] as const,
  ofSpace: (spaceId: string) => [...conversationLinkKeys.all(), spaceId] as const,
  list: (spaceId: string, conversationId: string) =>
    [...conversationLinkKeys.ofSpace(spaceId), conversationId] as const,
};

export const conversationLinkQueries = {
  // The links below a conversation's header (specification 3.33), for its members, in their order. null where the server
  // does not know the route yet (a pod of the previous release, specification section 9), and for a conversation the
  // person has lost: there are no links then, and none can be added.
  list: (spaceId: string, conversationId: string) =>
    queryOptions({
      queryKey: conversationLinkKeys.list(spaceId, conversationId),
      queryFn: async ({ signal }): Promise<ConversationLinkList | null> => {
        try {
          const { data } = await api.GET(LIST_PATH, { params: { path: { spaceId, conversationId } }, signal });
          if (data === undefined) {
            throw clientError("unknown", "Response without body");
          }
          return data;
        } catch (error) {
          if (hasErrorCode(error, "not_found")) {
            return null;
          }
          throw error;
        }
      },
      // Events keep it current (src/lib/realtime); it reloads after an interruption, not after a time.
      staleTime: Number.POSITIVE_INFINITY,
    }),
};
