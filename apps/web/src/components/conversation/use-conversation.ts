import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { hasErrorCode } from "@/lib/api/errors";
import { withConversation } from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import type { Conversation, Space } from "@/types";

export type ConversationState =
  | { status: "ready"; conversation: Conversation }
  | { status: "pending" }
  // Es gibt sie für dieses Mitglied nicht mehr: gelöscht, privat geworden oder aus einem privaten Channel entfernt.
  | { status: "gone" };

// Die Konversation zur Adresse: aus der eigenen Liste, sonst einzeln geladen (ein öffentlicher Channel, dem man nicht angehört). `departing`: Die Person verlässt oder löscht sie gerade selbst; dann wird nicht mehr nach ihr gefragt.
export function useConversation(space: Space, conversationId: string, departing: boolean): ConversationState {
  const queryClient = useQueryClient();
  const spaceId = space.id;
  const { data } = useSuspenseQuery(conversationQueries.list(spaceId));
  const own = data.items.find((entry) => entry.id === conversationId);
  // Was nur seine Mitglieder sehen (privater Channel, Direktnachricht), ist für die Person weg, sobald es nicht mehr in der eigenen Liste steht. Nachfragen brächte nur „nicht gefunden“.
  const closed = own !== undefined && own.kind !== "public";
  const [wasClosed, setWasClosed] = useState(closed);
  if (own !== undefined && closed !== wasClosed) {
    setWasClosed(closed);
  }
  const lost = own === undefined && wasClosed;
  const detail = useQuery({
    ...conversationQueries.detail(spaceId, conversationId),
    enabled: own === undefined && !lost && !departing,
    throwOnError: (error) => !hasErrorCode(error, "not_found"),
  });
  const joined = own === undefined && !departing && detail.data?.membership != null ? detail.data : undefined;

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
  if (departing) {
    return { status: "pending" };
  }
  if (lost || detail.isError) {
    return { status: "gone" };
  }
  return detail.data === undefined ? { status: "pending" } : { status: "ready", conversation: detail.data };
}
