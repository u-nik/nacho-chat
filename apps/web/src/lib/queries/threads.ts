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
    throw clientError("unknown", "Antwort ohne Körper");
  }
  return data;
}

export const threadQueries = {
  // Der Thread einer Nachricht, wie die Person ihn sieht: die Ausgangsnachricht, ob sie folgt und bis wohin sie gelesen hat.
  detail: (spaceId: string, conversationId: string, messageId: string) =>
    queryOptions({
      ...$api.queryOptions("get", THREAD_PATH, { params: { path: { spaceId, conversationId, messageId } } }),
      // Events halten ihn aktuell (src/lib/realtime); neu geladen wird nach einer Unterbrechung, nicht nach Zeit.
      staleTime: Number.POSITIVE_INFINITY,
    }),
  // Die Antworten eines Threads: Der Ausschnitt beginnt am Ende und wächst nach oben; neue Antworten setzen Events an.
  replies: (spaceId: string, conversationId: string, messageId: string) =>
    infiniteQueryOptions({
      queryKey: $api.queryOptions("get", REPLIES_PATH, { params: { path: { spaceId, conversationId, messageId } } })
        .queryKey,
      queryFn: ({ pageParam, signal }) => fetchRepliesPage(spaceId, conversationId, messageId, pageParam, signal),
      initialPageParam: {} as HistoryParam,
      // Nur für das Neuladen: Es holt die Seiten von der ältesten an und schließt jede an die davor an.
      getNextPageParam: (_lastPage: MessageList, pages: MessageList[]) => newerParam(pages),
      getPreviousPageParam: (_firstPage: MessageList, pages: MessageList[]) => olderParam(pages),
      staleTime: Number.POSITIVE_INFINITY,
    }),
  // Die Threads, denen die Person im Space folgt, die jüngste Antwort zuerst.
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
  // Antworten, die gesendet, aber noch nicht bestätigt sind; wie der Ausgang einer Konversation (messageQueries.outbox).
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
  // Die Antworten aller Threads.
  replies: () => ["get", REPLIES_PATH] as const,
  // Jeder einzeln geladene Thread.
  details: () => ["get", THREAD_PATH] as const,
};
