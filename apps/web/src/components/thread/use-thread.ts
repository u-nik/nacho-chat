import { useQuery, useQueryClient, useSuspenseInfiniteQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import { $api } from "@/lib/api/client";
import { type History, type HistoryRow, historyMessages, historyRows, latestPage } from "@/lib/messages";
import { isSending, pendingOutgoing } from "@/lib/outbox";
import { trimUnlessShown } from "@/lib/queries/changes";
import { reportMutationError } from "@/lib/queries/client";
import { adoptThread, dropThreadFollow } from "@/lib/queries/sync";
import { showRepliesAt, threadQueries } from "@/lib/queries/threads";
import { useMessages } from "@/messages";
import type { Message } from "@/types";

const SUBSCRIPTION_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/thread/subscription";

export interface ThreadView {
  root: Message;
  following: boolean;
  lastReadSeq: number;
  // For whoever does not follow: the latest reply that notified them through a group or a keyword and that they have not
  // read.
  noticeSeq: number | null;
  replies: Message[];
  // The replies with what is above them, at the end what has not been sent yet.
  rows: HistoryRow[];
  // There is more before what is loaded.
  hasOlder: boolean;
  // What is loaded reaches the latest reply.
  atEnd: boolean;
  // The highest loaded sequence number in the thread; 0 without replies.
  lastSeq: number;
  // When something was last submitted that is not confirmed yet.
  lastQueuedAt: string | null;
  sending: boolean;
  loadingOlder: boolean;
  loadingNewer: boolean;
  // No fetch is running and none has failed: reaching the end of what is loaded may load more.
  idle: boolean;
  // What loading more failed on last; null if nothing failed.
  error: unknown;
  // What failed was loading older replies: "Try again" loads them above what is in view.
  olderFailed: boolean;
  // A fetch waits for the network (offline, or a retry in a hidden tab); it may be the one for older replies.
  paused: boolean;
  loadOlder: () => void;
  loadNewer: () => void;
  retry: () => void;
  // A jump to the end is on its way.
  jumping: boolean;
  // How many times the slice from the end that `showLatest` requested has arrived.
  landed: number;
  // Sets the slice to the end of the thread; once it is there, `landed` moves forward. A failure is reported here.
  showLatest: () => void;
  setFollowing: (following: boolean) => void;
  changingFollow: boolean;
}

// A thread: the root message, how the person relates to it, and its replies. The slice loads more in both directions,
// like a conversation's history: it starts at the end, or around the reply a permalink links to (useThreadOpening);
// events append new replies.
export function useThread(spaceId: string, ownMemberId: string, conversationId: string, rootId: string): ThreadView {
  const texts = useMessages().thread;
  const queryClient = useQueryClient();
  const { data: thread } = useSuspenseQuery(threadQueries.detail(spaceId, conversationId, rootId));
  const query = useSuspenseInfiniteQuery(threadQueries.replies(spaceId, conversationId, rootId));
  const { data: outbox } = useQuery(threadQueries.outbox(spaceId, conversationId, rootId));
  const { pages } = query.data;
  // Counts only on opening: the "New" divider does not move with the read state.
  const [unreadAfterSeq] = useState(() => (thread.following && thread.unreadCount > 0 ? thread.lastReadSeq : null));
  // The jump to the end: how many fetches are running for it and how many have arrived.
  const [jump, setJump] = useState({ running: 0, landed: 0 });

  const replies = useMemo(() => historyMessages(query.data), [query.data]);
  const firstSeq = replies[0]?.seq ?? 0;
  const lastSeq = replies.at(-1)?.seq ?? 0;
  const lastReplySeq = thread.root.thread?.lastReplySeq ?? 0;
  // An empty page at the edge is the server's statement that nothing more comes there; it takes precedence over what
  // the root message thinks.
  const hasOlder = firstSeq > 1 && !(pages.length > 1 && pages[0]?.items.length === 0);
  const atEnd = lastSeq >= lastReplySeq || (pages.length > 1 && pages.at(-1)?.items.length === 0);

  // Also in a slice that stops before the end of the thread: whoever sends from there is taken to the end, but if
  // that fails, the reply stays in reach where they are, on its way or failed with its retry.
  const outgoing = useMemo(() => pendingOutgoing(outbox, replies, ownMemberId), [outbox, replies, ownMemberId]);
  const rows = useMemo(
    () => historyRows(replies, outgoing, { unreadAfterSeq, ownMemberId, inThread: true }),
    [replies, outgoing, unreadAfterSeq, ownMemberId],
  );

  // With the view, the pages go that only paging needed: the newest stays. A slice that no longer reaches the end has
  // none of use to the next view, which opens at the end or at a linked reply (useThreadOpening).
  const shed = useEffectEvent(() => {
    const repliesKey = threadQueries.replies(spaceId, conversationId, rootId).queryKey;
    void trimUnlessShown<History>(queryClient, repliesKey, (slice) => (atEnd ? latestPage(slice) : null));
  });
  useEffect(() => () => shed(), []);

  const { fetchNextPage, fetchPreviousPage, refetch, isFetching, isError } = query;
  const loadOlder = useCallback(() => void fetchPreviousPage(), [fetchPreviousPage]);
  const loadNewer = useCallback(() => void fetchNextPage(), [fetchNextPage]);

  const loadFailed = texts.loadFailed;
  const showLatest = useCallback(() => {
    setJump((current) => ({ ...current, running: current.running + 1 }));
    showRepliesAt(queryClient, spaceId, conversationId, rootId, lastReplySeq, {}).then(
      () => setJump((current) => ({ running: current.running - 1, landed: current.landed + 1 })),
      (error: unknown) => {
        setJump((current) => ({ ...current, running: current.running - 1 }));
        reportMutationError(loadFailed, error);
      },
    );
  }, [queryClient, spaceId, conversationId, rootId, lastReplySeq, loadFailed]);

  const target = { params: { path: { spaceId, conversationId, messageId: rootId } } };
  const follow = $api.useMutation("put", SUBSCRIPTION_PATH, {
    meta: { errorToast: texts.followFailed },
    onSuccess: (followed, variables) => adoptThread(queryClient, variables.params.path.spaceId, followed),
  });
  const unfollow = $api.useMutation("delete", SUBSCRIPTION_PATH, {
    meta: { errorToast: texts.followFailed },
    onSuccess: (_nothing, variables) => {
      const { path } = variables.params;
      dropThreadFollow(queryClient, path.spaceId, path.conversationId, path.messageId);
    },
  });

  return {
    root: thread.root,
    following: thread.following,
    lastReadSeq: thread.lastReadSeq,
    noticeSeq: thread.noticeSeq,
    replies,
    rows,
    hasOlder,
    atEnd,
    lastSeq,
    lastQueuedAt: outbox.at(-1)?.createdAt ?? null,
    sending: isSending(outbox),
    loadingOlder: query.isFetchingPreviousPage,
    loadingNewer: query.isFetchingNextPage,
    // During the jump, reaching the end loads nothing more: every fetch of the old slice would restore it as soon as it
    // answers.
    idle: !isFetching && !isError && jump.running === 0,
    jumping: jump.running > 0,
    landed: jump.landed,
    error: isError ? query.error : null,
    olderFailed: query.isFetchPreviousPageError,
    paused: query.isPaused,
    loadOlder,
    loadNewer,
    retry: () => {
      if (query.isFetchPreviousPageError) {
        void fetchPreviousPage();
      } else if (query.isFetchNextPageError) {
        void fetchNextPage();
      } else {
        void refetch();
      }
    },
    showLatest,
    setFollowing: (following) => (following ? follow.mutate(target) : unfollow.mutate(target)),
    changingFollow: follow.isPending || unfollow.isPending,
  };
}
