import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { threadQueries } from "@/lib/queries/threads";
import { unreadReplies } from "@/lib/threads";
import type { ThreadList } from "@/types";

const NOTHING_LOADED: ThreadList[] = [];

interface UnreadReplies {
  // By root message: how many replies of its thread the person has not read. Only threads they follow and that have
  // something unread are in it.
  counts: ReadonlyMap<string, number>;
  // Whether all followed threads are loaded: before that, a message without a mark may still get one.
  status: "pending" | "ready" | "failed";
  // What loading the followed threads failed on; null if nothing failed. Without them no message is marked.
  error: unknown;
  retry: () => void;
}

// Which messages of a conversation carry a thread the person follows and has not read to its end: the history marks
// them. A message is the same for everyone, so this does not come with it; events keep it current (src/lib/realtime).
export function useUnreadReplies(spaceId: string, conversationId: string): UnreadReplies {
  const query = useInfiniteQuery(threadQueries.inConversation(spaceId, conversationId));
  const { data, hasNextPage, isFetching, isError, fetchNextPage, refetch } = query;

  // The list comes in pages, and a thread with something unread can be on any of them: all of them load. A reload that
  // started since this was rendered is not given up for the next page: what is loaded would then count as current.
  useEffect(() => {
    if (hasNextPage && !isFetching && !isError) {
      void fetchNextPage({ cancelRefetch: false });
    }
  }, [hasNextPage, isFetching, isError, fetchNextPage]);

  const pages = data?.pages ?? NOTHING_LOADED;
  const counts = useMemo(() => unreadReplies(pages, conversationId), [pages, conversationId]);

  return {
    counts,
    status: isError ? "failed" : data === undefined || hasNextPage || isFetching ? "pending" : "ready",
    error: isError ? query.error : null,
    retry: () => void (query.isFetchNextPageError ? fetchNextPage() : refetch()),
  };
}
