import { infiniteQueryOptions, type QueryClient, queryOptions } from "@tanstack/react-query";
import { HISTORY_PAGE_SIZE } from "@/constants/chat";
import { $api, api } from "@/lib/api/client";
import { clientError, hasErrorCode } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import {
  aroundBefore,
  aroundParam,
  coversSeq,
  findMessage,
  HISTORY_WINDOW,
  type HistoryPage,
  type HistoryParam,
} from "@/lib/messages";
import type { OutgoingMessage } from "@/lib/outbox";
import { cursorQuery, cursorQueryOptions } from "./cursor";
import { messageQueries, pageOf, settleStored, showSliceAt } from "./messages";

const MESSAGE = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}";
const REPLIES_PATH = `${MESSAGE}/replies` satisfies keyof paths;
const THREAD_PATH = `${MESSAGE}/thread` satisfies keyof paths;
const THREADS_PATH = "/api/v1/spaces/{spaceId}/threads" satisfies keyof paths;

// A page of a thread's replies. What it contains no longer waits in the thread's outbox (settleStored).
async function fetchRepliesPage(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  messageId: string,
  param: HistoryParam,
  signal?: AbortSignal,
): Promise<HistoryPage> {
  const { data } = await api.GET(REPLIES_PATH, {
    params: { path: { spaceId, conversationId, messageId }, query: { ...param, limit: HISTORY_PAGE_SIZE } },
    ...(signal === undefined ? {} : { signal }),
  });
  if (data === undefined) {
    throw clientError("unknown", "Response without body");
  }
  settleStored(queryClient, threadQueries.outbox(spaceId, conversationId, messageId).queryKey, spaceId, data);
  return pageOf(data, param);
}

export const threadQueries = {
  // A message's thread as the person sees it: the root message, whether they follow it and how far they have read it.
  detail: (spaceId: string, conversationId: string, messageId: string) =>
    queryOptions({
      ...$api.queryOptions("get", THREAD_PATH, { params: { path: { spaceId, conversationId, messageId } } }),
      // Events keep it current (src/lib/realtime); it reloads after an interruption, not after a time.
      staleTime: Number.POSITIVE_INFINITY,
    }),
  // A thread's replies: a slice that grows in both directions, like a conversation's history and up to the same limit
  // of pages (HISTORY_WINDOW). It starts at the end unless a reply's permalink has moved it (openThread); events append
  // new replies at the end.
  replies: (spaceId: string, conversationId: string, messageId: string) =>
    infiniteQueryOptions({
      queryKey: $api.queryOptions("get", REPLIES_PATH, { params: { path: { spaceId, conversationId, messageId } } })
        .queryKey,
      queryFn: ({ client, pageParam, signal }) =>
        fetchRepliesPage(client, spaceId, conversationId, messageId, pageParam, signal),
      initialPageParam: {} as HistoryParam,
      ...HISTORY_WINDOW,
      staleTime: Number.POSITIVE_INFINITY,
    }),
  // The threads the person follows in the Space, newest reply first.
  list: (spaceId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", THREADS_PATH, { params: { path: { spaceId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(THREADS_PATH, {
          params: { path: { spaceId }, query: cursorQuery(cursor) },
          signal,
        });
        return data;
      },
    ),
  // The threads the person follows in one conversation: its history marks with them the messages whose thread has
  // unread replies.
  inConversation: (spaceId: string, conversationId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", THREADS_PATH, { params: { path: { spaceId }, query: { conversationId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(THREADS_PATH, {
          params: { path: { spaceId }, query: { conversationId, ...cursorQuery(cursor) } },
          signal,
        });
        return data;
      },
    ),
  // Replies that have been sent but not yet confirmed; like a conversation's outbox (messageQueries.outbox).
  outbox: (spaceId: string, conversationId: string, messageId: string) =>
    queryOptions({
      queryKey: ["thread-outbox", spaceId, conversationId, messageId] as const,
      enabled: false,
      initialData: (): OutgoingMessage[] => [],
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: Number.POSITIVE_INFINITY,
    }),
};

export const threadKeys = {
  // The replies of all threads.
  replies: () => ["get", REPLIES_PATH] as const,
  // The replies of the threads of one conversation.
  repliesIn: (spaceId: string, conversationId: string) =>
    ["get", REPLIES_PATH, { params: { path: { spaceId, conversationId } } }] as const,
  // Every thread loaded individually.
  details: () => ["get", THREAD_PATH] as const,
  // Those of one Space.
  detailsOf: (spaceId: string) => ["get", THREAD_PATH, { params: { path: { spaceId } } }] as const,
  // The followed threads per conversation (threadQueries.inConversation), of one Space or of all; the lists of whole
  // Spaces are not among them.
  inConversations: (spaceId?: string) =>
    ["get", THREADS_PATH, { params: { ...(spaceId === undefined ? {} : { path: { spaceId } }), query: {} } }] as const,
  // The threads of one conversation loaded individually.
  detailsIn: (spaceId: string, conversationId: string) =>
    ["get", THREAD_PATH, { params: { path: { spaceId, conversationId } } }] as const,
};

// The reply's sequence number in the thread; null if it is none of this thread's or does not exist for the person.
async function linkedReplySeq(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  rootId: string,
  replyId: string,
): Promise<number | null> {
  try {
    const reply = await queryClient.ensureQueryData(messageQueries.detail(spaceId, conversationId, replyId));
    return reply.threadRootId === rootId ? reply.seq : null;
  } catch (error) {
    if (hasErrorCode(error, "not_found") || hasErrorCode(error, "invalid_request")) {
      return null;
    }
    throw error;
  }
}

// Whether the slice in the cache already contains the position where the thread opens: the linked reply, otherwise
// the end. Without a slice the thread loads from its end by itself.
export function threadOpensAt(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  rootId: string,
  replyId: string | null,
): boolean {
  const slice = queryClient.getQueryData(threadQueries.replies(spaceId, conversationId, rootId).queryKey);
  if (replyId !== null) {
    return findMessage(slice, replyId) !== null;
  }
  if (slice === undefined) {
    return true;
  }
  const thread = queryClient.getQueryData(threadQueries.detail(spaceId, conversationId, rootId).queryKey);
  return thread !== undefined && coversSeq(slice, thread.root.thread?.lastReplySeq ?? 0);
}

// Moves the slice of a thread's replies to the page around a position if the slice does not contain it.
export function showRepliesAt(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  rootId: string,
  targetSeq: number,
  param: HistoryParam,
): Promise<void> {
  const repliesKey = threadQueries.replies(spaceId, conversationId, rootId).queryKey;
  return showSliceAt(queryClient, repliesKey, targetSeq, param, (from) =>
    fetchRepliesPage(queryClient, spaceId, conversationId, rootId, from),
  );
}

// Fetches the slice at which the thread opens: around the linked reply, however far back it is, otherwise the end. A
// linked reply that does not exist or belongs to another thread opens it as if there were no link.
export async function openThread(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  rootId: string,
  replyId: string | null,
): Promise<void> {
  const thread = await queryClient.ensureQueryData(threadQueries.detail(spaceId, conversationId, rootId));
  const anchorSeq =
    replyId === null ? null : await linkedReplySeq(queryClient, spaceId, conversationId, rootId, replyId);
  const lastReplySeq = thread.root.thread?.lastReplySeq ?? 0;
  const param = anchorSeq === null ? {} : aroundParam(anchorSeq, lastReplySeq);
  await showRepliesAt(queryClient, spaceId, conversationId, rootId, anchorSeq ?? lastReplySeq, param);
  if (anchorSeq !== null && param.before === undefined) {
    // Near the end of the thread that was its newest page. If so many replies arrived before the answer that the page
    // no longer holds the linked one, the page by the reply's own bound does; otherwise there is nothing to fetch.
    await showRepliesAt(queryClient, spaceId, conversationId, rootId, anchorSeq, { before: aroundBefore(anchorSeq) });
  }
}
