import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { HISTORY_PAGE_SIZE } from "@/constants/chat";
import { $api, api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import { type HistoryParam, newerParam, olderParam } from "@/lib/messages";
import type { OutgoingMessage } from "@/lib/outbox";
import type { MessageList } from "@/types";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const MESSAGE = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}";
const REPLIES_PATH = `${MESSAGE}/replies` satisfies keyof paths;
const THREAD_PATH = `${MESSAGE}/thread` satisfies keyof paths;
const THREADS_PATH = "/api/v1/spaces/{spaceId}/threads" satisfies keyof paths;

async function fetchRepliesPage(
  spaceId: string,
  conversationId: string,
  messageId: string,
  param: HistoryParam,
  signal: AbortSignal,
): Promise<MessageList> {
  const { data } = await api.GET(REPLIES_PATH, {
    params: { path: { spaceId, conversationId, messageId }, query: { ...param, limit: HISTORY_PAGE_SIZE } },
    signal,
  });
  if (data === undefined) {
    throw clientError("unknown", "Response without body");
  }
  return data;
}

export const threadQueries = {
  // A message's thread as the person sees it: the root message, whether they follow it and how far they have read it.
  detail: (spaceId: string, conversationId: string, messageId: string) =>
    queryOptions({
      ...$api.queryOptions("get", THREAD_PATH, { params: { path: { spaceId, conversationId, messageId } } }),
      // Events keep it current (src/lib/realtime); it reloads after an interruption, not after a time.
      staleTime: Number.POSITIVE_INFINITY,
    }),
  // A thread's replies: the slice starts at the end and grows upward; events append new replies.
  replies: (spaceId: string, conversationId: string, messageId: string) =>
    infiniteQueryOptions({
      queryKey: $api.queryOptions("get", REPLIES_PATH, { params: { path: { spaceId, conversationId, messageId } } })
        .queryKey,
      queryFn: ({ pageParam, signal }) => fetchRepliesPage(spaceId, conversationId, messageId, pageParam, signal),
      initialPageParam: {} as HistoryParam,
      // Only for reloading: it fetches the pages from the oldest on and attaches each to the one before.
      getNextPageParam: (_lastPage: MessageList, pages: MessageList[]) => newerParam(pages),
      getPreviousPageParam: (_firstPage: MessageList, pages: MessageList[]) => olderParam(pages),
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
  // Every thread loaded individually.
  details: () => ["get", THREAD_PATH] as const,
};
