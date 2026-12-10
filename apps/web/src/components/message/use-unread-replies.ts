import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { hasErrorCode } from "@/lib/api/errors";
import { threadQueries } from "@/lib/queries/threads";
import { unreadReplies } from "@/lib/threads";
import type { ThreadList } from "@/types";

const NOTHING_LOADED: ThreadList[] = [];
const NOTHING_MARKED: ReadonlyMap<string, number> = new Map();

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

  // Whoever no longer belongs to the conversation (left on another device, and this page has not heard yet) follows
  // nothing there. That answer is no failure to report: nothing is marked, and the history goes once the page learns.
  const gone = isError && (hasErrorCode(query.error, "forbidden") || hasErrorCode(query.error, "not_found"));
  const pages = data?.pages ?? NOTHING_LOADED;
  const counts = useMemo(
    () => (gone ? NOTHING_MARKED : unreadReplies(pages, conversationId)),
    [gone, pages, conversationId],
  );

  return {
    counts,
    // After such an answer the list can be asked for again (the person came back): until that answer, nothing is sure.
    status: gone
      ? isFetching
        ? "pending"
        : "ready"
      : isError
        ? "failed"
        : data === undefined || hasNextPage || isFetching
          ? "pending"
          : "ready",
    error: isError && !gone ? query.error : null,
    retry: () => void (query.isFetchNextPageError ? fetchNextPage() : refetch()),
  };
}
