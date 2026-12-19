import { useQuery } from "@tanstack/react-query";
import { MEMBER_REFERENCE_STALE_MS } from "@/constants/chat";
import { hasErrorCode } from "@/lib/api/errors";
import { isChannel } from "@/lib/conversations";
import { memberQueries } from "@/lib/queries/members";
import type { Conversation, Member } from "@/types";

// Who created a channel, asked for as soon as its history has a message, so that the line at its start is ready
// before the start comes into view: null for nobody the reader sees, undefined while open or failed otherwise.
export function useCreator(spaceId: string, conversation: Conversation, written: boolean): Member | null | undefined {
  const createdBy = isChannel(conversation) ? conversation.createdBy : null;
  const creator = useQuery({
    ...memberQueries.one(spaceId, createdBy ?? ""),
    // An empty conversation shows no start.
    enabled: createdBy !== null && written,
    staleTime: MEMBER_REFERENCE_STALE_MS,
    // Whoever was asked for in vain is not asked for again each time the channel opens.
    retryOnMount: false,
  });
  if (createdBy === null || hasErrorCode(creator.error, "not_found")) {
    return null;
  }
  return creator.data;
}
