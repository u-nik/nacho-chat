import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { hasErrorCode } from "@/lib/api/errors";
import { conversationQueries } from "@/lib/queries/conversations";
import { reloadConversation } from "@/lib/queries/sync";
import type { Conversation, Space } from "@/types";

export type ConversationState =
  | { status: "ready"; conversation: Conversation }
  | { status: "pending" }
  // It no longer exists for this member: deleted, made private, or the member was removed from a private channel.
  | { status: "gone" };

// The conversation for the URL: from the person's list, otherwise loaded on its own (a public channel the person does
// not belong to). `departing`: the person is leaving or deleting it themselves right now; no more requests are made for
// it then.
export function useConversation(space: Space, conversationId: string, departing: boolean): ConversationState {
  const queryClient = useQueryClient();
  const spaceId = space.id;
  const list = useSuspenseQuery(conversationQueries.list(spaceId));
  const own = list.data.items.find((entry) => entry.id === conversationId);
  // Whatever only its members see (private channel, direct message) is gone for the person as soon as it is no longer
  // in their list. Asking would only return "not found".
  const closed = own !== undefined && own.kind !== "public";
  const [wasClosed, setWasClosed] = useState(closed);
  if (own !== undefined && closed !== wasClosed) {
    setWasClosed(closed);
  }
  const lost = own === undefined && wasClosed;
  const asking = own === undefined && !lost && !departing;
  const detail = useQuery({
    ...conversationQueries.detail(spaceId, conversationId),
    enabled: asking,
    throwOnError: (error) => !hasErrorCode(error, "not_found"),
  });
  // The single fetch calls the person a member, but the list does not include the conversation: one of the two states
  // is older. Only a new fetch shows which one.
  const unsettled = asking && detail.data !== undefined && detail.data.membership !== null;
  // The state of the list that the contradiction is with; null without a contradiction.
  const unsettledAt = unsettled ? list.dataUpdatedAt : null;

  // Once more with every state of the list that does not resolve the contradiction: `reloadConversation` does not enter
  // a response that is older than what the list has learned since.
  useEffect(() => {
    if (unsettledAt !== null) {
      // If the fetch fails, the list reloads (reloadConversation); there is nothing more to do here.
      reloadConversation(queryClient, spaceId, conversationId).catch(() => {});
    }
  }, [queryClient, spaceId, conversationId, unsettledAt]);

  if (own !== undefined) {
    return { status: "ready", conversation: own };
  }
  if (departing) {
    return { status: "pending" };
  }
  if (lost || detail.isError) {
    return { status: "gone" };
  }
  return detail.data === undefined || unsettled
    ? { status: "pending" }
    : { status: "ready", conversation: detail.data };
}
