import { useQuery, useQueryClient, useSuspenseInfiniteQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { $api } from "@/lib/api/client";
import { type HistoryRow, historyMessages, historyRows } from "@/lib/messages";
import { isSending, pendingOutgoing } from "@/lib/outbox";
import { adoptThread, dropThreadFollow } from "@/lib/queries/sync";
import { threadQueries } from "@/lib/queries/threads";
import { useMessages } from "@/messages";
import type { Message } from "@/types";

const SUBSCRIPTION_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/thread/subscription";

export interface ThreadView {
  root: Message;
  following: boolean;
  lastReadSeq: number;
  replies: Message[];
  // Die Antworten mit dem, was über ihnen steht, am Ende das noch nicht Gesendete.
  rows: HistoryRow[];
  // Vor dem Geladenen gibt es mehr.
  hasOlder: boolean;
  // Das Geladene reicht bis zur jüngsten Antwort.
  atEnd: boolean;
  // Die höchste geladene Sequenznummer im Thread; 0 ohne Antworten.
  lastSeq: number;
  // Wann zuletzt etwas abgeschickt wurde, das noch nicht bestätigt ist.
  lastQueuedAt: string | null;
  sending: boolean;
  loadingOlder: boolean;
  // Woran das Nachladen zuletzt scheiterte; null, wenn nichts scheiterte.
  error: unknown;
  loadOlder: () => void;
  retry: () => void;
  setFollowing: (following: boolean) => void;
  changingFollow: boolean;
}

// Ein Thread: die Ausgangsnachricht, wie die Person zu ihm steht, und seine Antworten. Der Ausschnitt beginnt am Ende und wächst nach oben; neue Antworten setzen Events an.
export function useThread(spaceId: string, ownMemberId: string, conversationId: string, rootId: string): ThreadView {
  const texts = useMessages().thread;
  const queryClient = useQueryClient();
  const { data: thread } = useSuspenseQuery(threadQueries.detail(spaceId, conversationId, rootId));
  const query = useSuspenseInfiniteQuery(threadQueries.replies(spaceId, conversationId, rootId));
  const { data: outbox } = useQuery(threadQueries.outbox(spaceId, conversationId, rootId));
  const { pages } = query.data;
  // Zählt nur beim Öffnen: Der Trenner „Neu“ wandert nicht mit dem Lesestand.
  const [unreadAfterSeq] = useState(() => (thread.following && thread.unreadCount > 0 ? thread.lastReadSeq : null));

  const replies = useMemo(() => historyMessages(query.data), [query.data]);
  const firstSeq = replies[0]?.seq ?? 0;
  const lastSeq = replies.at(-1)?.seq ?? 0;
  const hasOlder = firstSeq > 1 && !(pages.length > 1 && pages[0]?.items.length === 0);
  const lastReplySeq = thread.root.thread?.lastReplySeq ?? 0;
  const atEnd = lastSeq >= lastReplySeq;

  const outgoing = useMemo(
    () => (atEnd ? pendingOutgoing(outbox, replies, ownMemberId) : []),
    [atEnd, outbox, replies, ownMemberId],
  );
  const rows = useMemo(
    () => historyRows(replies, outgoing, { unreadAfterSeq, ownMemberId }),
    [replies, outgoing, unreadAfterSeq, ownMemberId],
  );

  const { fetchNextPage, fetchPreviousPage, refetch, isFetching, isError } = query;
  // Der Thread reicht weiter als das Geladene (nach einer Unterbrechung, oder das Event der Antwort fehlt noch): Das Fehlende kommt nach.
  useEffect(() => {
    if (!atEnd && !isFetching && !isError) {
      void fetchNextPage();
    }
  }, [atEnd, isFetching, isError, fetchNextPage]);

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
    replies,
    rows,
    hasOlder,
    atEnd,
    lastSeq,
    lastQueuedAt: outbox.at(-1)?.createdAt ?? null,
    sending: isSending(outbox),
    loadingOlder: query.isFetchingPreviousPage,
    error: isError ? query.error : null,
    loadOlder: () => void fetchPreviousPage(),
    retry: () => {
      if (query.isFetchPreviousPageError) {
        void fetchPreviousPage();
      } else if (query.isFetchNextPageError) {
        void fetchNextPage();
      } else {
        void refetch();
      }
    },
    setFollowing: (following) => (following ? follow.mutate(target) : unfollow.mutate(target)),
    changingFollow: follow.isPending || unfollow.isPending,
  };
}
