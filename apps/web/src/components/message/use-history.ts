import { useQuery, useQueryClient, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import {
  type HistoryRow,
  historyMessages,
  historyRows,
  latestPage,
  type History as Slice,
  startParam,
} from "@/lib/messages";
import { isSending, type OutgoingMessage, pendingOutgoing } from "@/lib/outbox";
import { trimUnlessShown } from "@/lib/queries/changes";
import { reportMutationError } from "@/lib/queries/client";
import { messageQueries, showHistoryAt } from "@/lib/queries/messages";
import { useMessages } from "@/messages";
import type { Conversation, Message } from "@/types";

const NOTHING_OUTGOING: OutgoingMessage[] = [];

interface ReadingMark {
  // The read state that the "New" divider stands behind; null without a divider.
  unreadAfterSeq: number | null;
  // The person has marked something as unread: the state stays put until they read on.
  held: boolean;
}

interface History {
  messages: Message[];
  rows: HistoryRow[];
  // There is more before what is loaded.
  hasOlder: boolean;
  // What is loaded reaches the latest message of the conversation.
  atEnd: boolean;
  // The highest loaded sequence number; 0 without messages.
  lastSeq: number;
  // When something was last submitted that is not confirmed yet; if the time moves forward, the person has just sent.
  lastQueuedAt: string | null;
  // One of the person's own messages is on its way to the server.
  sending: boolean;
  loadingOlder: boolean;
  loadingNewer: boolean;
  // No fetch is running and none has failed: scrolling may load more.
  idle: boolean;
  // How many times the range from the end that `showLatest` requested has arrived.
  landed: number;
  // What loading more failed on last; null if nothing failed.
  error: unknown;
  loadOlder: () => void;
  loadNewer: () => void;
  retry: () => void;
  // Sets the range to the end of the conversation; once it is there, `landed` moves forward.
  showLatest: () => void;
  held: boolean;
  // Marked as unread: the "New" divider moves behind this read state, and the state stays put.
  holdUnreadAt: (lastReadSeq: number) => void;
  // The person reads on: the read state may follow again.
  readOn: () => void;
}

// A conversation's history: a range that loads more in both directions, with what has not been sent yet at the end.
export function useHistory(spaceId: string, ownMemberId: string, conversation: Conversation): History {
  const texts = useMessages().history;
  const queryClient = useQueryClient();
  const conversationId = conversation.id;
  const conversationLastSeq = conversation.lastSeq;
  // Both count only on opening: the start of the range and the divider do not move with the read state.
  const [start] = useState(() => startParam(conversation, null));
  const [mark, setMark] = useState<ReadingMark>(() => ({
    unreadAfterSeq:
      conversation.membership !== null && conversation.membership.unreadCount > 0
        ? conversation.membership.lastReadSeq
        : null,
    held: false,
  }));

  // The jump to the end: how many fetches are running for it and how many have arrived.
  const [jump, setJump] = useState({ running: 0, landed: 0 });

  const query = useSuspenseInfiniteQuery(messageQueries.history(spaceId, conversationId, start));
  const { data: outbox } = useQuery(messageQueries.outbox(spaceId, conversationId));
  const { pages } = query.data;

  const messages = useMemo(() => historyMessages(query.data), [query.data]);
  const firstSeq = messages[0]?.seq ?? 0;
  const lastSeq = messages.at(-1)?.seq ?? 0;
  // An empty page at the edge is the server's statement that nothing more comes there; it takes precedence over what
  // the list thinks.
  const hasOlder = firstSeq > 1 && !(pages.length > 1 && pages[0]?.items.length === 0);
  const atEnd = lastSeq >= conversationLastSeq || (pages.length > 1 && pages.at(-1)?.items.length === 0);

  const outgoing = useMemo(
    () => (atEnd ? pendingOutgoing(outbox, messages, ownMemberId) : NOTHING_OUTGOING),
    [atEnd, outbox, messages, ownMemberId],
  );
  const { unreadAfterSeq } = mark;
  const rows = useMemo(
    () => historyRows(messages, outgoing, { unreadAfterSeq, ownMemberId }),
    [messages, outgoing, unreadAfterSeq, ownMemberId],
  );

  // With the view, the pages go that only scrolling needed: the newest stays, where the history opens again. A slice
  // that no longer reaches the end has none of use there.
  const shed = useEffectEvent(() => {
    const historyKey = messageQueries.history(spaceId, conversationId).queryKey;
    void trimUnlessShown<Slice>(queryClient, historyKey, (slice) => (atEnd ? latestPage(slice) : null));
  });
  useEffect(() => () => shed(), []);

  const { fetchPreviousPage, fetchNextPage, refetch, isFetching, isError } = query;
  const loadOlder = useCallback(() => void fetchPreviousPage(), [fetchPreviousPage]);
  const loadNewer = useCallback(() => void fetchNextPage(), [fetchNextPage]);

  const retry = () => {
    if (query.isFetchPreviousPageError) {
      void fetchPreviousPage();
    } else if (query.isFetchNextPageError) {
      void fetchNextPage();
    } else {
      void refetch();
    }
  };

  const showLatest = useCallback(() => {
    setJump((current) => ({ ...current, running: current.running + 1 }));
    showHistoryAt(queryClient, spaceId, conversationId, conversationLastSeq, {}).then(
      () => setJump((current) => ({ running: current.running - 1, landed: current.landed + 1 })),
      (error: unknown) => {
        setJump((current) => ({ ...current, running: current.running - 1 }));
        reportMutationError(texts.loadFailed, error);
      },
    );
  }, [queryClient, spaceId, conversationId, conversationLastSeq, texts]);

  const holdUnreadAt = useCallback((lastReadSeq: number) => setMark({ unreadAfterSeq: lastReadSeq, held: true }), []);
  const readOn = useCallback(() => setMark((current) => (current.held ? { ...current, held: false } : current)), []);

  return {
    messages,
    rows,
    hasOlder,
    atEnd,
    lastSeq,
    lastQueuedAt: outbox.at(-1)?.createdAt ?? null,
    sending: isSending(outbox),
    loadingOlder: query.isFetchingPreviousPage,
    loadingNewer: query.isFetchingNextPage,
    // During the jump, scrolling loads nothing more: every fetch of the old range would restore it as soon as it
    // answers.
    idle: !isFetching && !isError && jump.running === 0,
    landed: jump.landed,
    error: isError ? query.error : null,
    loadOlder,
    loadNewer,
    retry,
    showLatest,
    held: mark.held,
    holdUnreadAt,
    readOn,
  };
}
