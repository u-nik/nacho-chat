import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { hasErrorCode } from "@/lib/api/errors";
import { withConversation } from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import type { Conversation, Space } from "@/types";

export type ConversationState =
  | { status: "ready"; conversation: Conversation }
  | { status: "pending" }
  // Es gibt sie für dieses Mitglied nicht mehr: gelöscht, privat geworden oder aus einem privaten Channel entfernt.
  | { status: "gone" };

// Die Konversation zur Adresse: aus der eigenen Liste, sonst einzeln geladen (ein öffentlicher Channel, dem man nicht angehört).
export function useConversation(space: Space, conversationId: string): ConversationState {
  const queryClient = useQueryClient();
  const spaceId = space.id;
  const { data } = useSuspenseQuery(conversationQueries.list(spaceId));
  const own = data.items.find((entry) => entry.id === conversationId);
  const detail = useQuery({
    ...conversationQueries.detail(spaceId, conversationId),
    enabled: own === undefined,
    throwOnError: (error) => !hasErrorCode(error, "not_found"),
  });
  const joined = own === undefined && detail.data?.membership != null ? detail.data : undefined;

  // Eben beigetreten oder hinzugefügt: Die Liste erfährt es sonst erst mit ihrem nächsten Laden, und nur dort stehen Lesestand und Zähler.
  useEffect(() => {
    if (joined !== undefined) {
      queryClient.setQueryData(conversationQueries.list(spaceId).queryKey, (current) =>
        withConversation(current, joined),
      );
    }
  }, [queryClient, spaceId, joined]);

  if (own !== undefined) {
    return { status: "ready", conversation: own };
  }
  if (detail.isError) {
    return { status: "gone" };
  }
  return detail.data === undefined ? { status: "pending" } : { status: "ready", conversation: detail.data };
}
