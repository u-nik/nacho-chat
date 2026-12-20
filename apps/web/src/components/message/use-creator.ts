import { useQueries } from "@tanstack/react-query";
import { MEMBER_REFERENCE_STALE_MS } from "@/constants/chat";
import { hasErrorCode } from "@/lib/api/errors";
import { isChannel } from "@/lib/conversations";
import { memberQueries } from "@/lib/queries/members";
import type { Conversation, Member } from "@/types";

// Who created a conversation, as far as the line at its start needs it: once known, null for nobody the reader sees.
export type CreatorLookup = { state: "pending" } | { state: "failed" } | { state: "known"; member: Member | null };

// Asked for as soon as a channel's history has a message, so that the line at its start is ready before the start
// comes into view. A conversation without a creator asks nothing and leaves nothing in the cache.
export function useCreator(spaceId: string, conversation: Conversation, written: boolean): CreatorLookup {
  const createdBy = isChannel(conversation) ? conversation.createdBy : null;
  const lookups =
    createdBy === null
      ? []
      : [
          {
            ...memberQueries.one(spaceId, createdBy),
            // An empty conversation shows no start.
            enabled: written,
            staleTime: MEMBER_REFERENCE_STALE_MS,
            // Whoever was asked for in vain is not asked for again each time the channel opens.
            retryOnMount: false,
          },
        ];
  const [creator] = useQueries({ queries: lookups });
  // A failure without "not found" stays silent: the line is left out (apps/web/AGENTS.md, Data flow and interaction).
  if (creator === undefined || hasErrorCode(creator.error, "not_found")) {
    return { state: "known", member: null };
  }
  if (creator.data !== undefined) {
    return { state: "known", member: creator.data };
  }
  return { state: creator.isError ? "failed" : "pending" };
}
