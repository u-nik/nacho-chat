import { infiniteQueryOptions, type QueryClient, queryOptions } from "@tanstack/react-query";
import { HISTORY_PAGE_SIZE } from "@/constants/chat";
import { $api, api } from "@/lib/api/client";
import { clientError, hasErrorCode } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import {
  coversSeq,
  findMessage,
  type HistoryParam,
  newerParam,
  olderParam,
  openingSeq,
  startParam,
} from "@/lib/messages";
import { type OutgoingMessage, pendingOutgoing } from "@/lib/outbox";
import type { Conversation, MessageList } from "@/types";
import { cacheStamp } from "./changes";
import { ownMemberIdIn } from "./spaces";

const MESSAGES_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages" satisfies keyof paths;

export async function fetchHistoryPage(
  spaceId: string,
  conversationId: string,
  param: HistoryParam,
  signal?: AbortSignal,
): Promise<MessageList> {
  const { data } = await api.GET(MESSAGES_PATH, {
    params: { path: { spaceId, conversationId }, query: { ...param, limit: HISTORY_PAGE_SIZE } },
    ...(signal === undefined ? {} : { signal }),
  });
  if (data === undefined) {
    throw clientError("unknown", "Antwort ohne Körper");
  }
  return data;
}

// Was eine Seite des Verlaufs enthält, wartet nicht mehr auf seine Bestätigung. Auch eine Nachricht, deren Senden hier als gescheitert gilt, kann angekommen sein; ihr Eintrag verschwindet dann, statt wieder aufzutauchen, sobald der Ausschnitt die Nachricht nicht mehr zeigt.
function settleStored(queryClient: QueryClient, spaceId: string, conversationId: string, page: MessageList): void {
  const outboxKey = messageQueries.outbox(spaceId, conversationId).queryKey;
  const outbox = queryClient.getQueryData(outboxKey);
  const ownMemberId = ownMemberIdIn(queryClient, spaceId);
  if (outbox === undefined || outbox.length === 0 || ownMemberId === null) {
    return;
  }
  const pending = pendingOutgoing(outbox, page.items, ownMemberId);
  if (pending.length < outbox.length) {
    queryClient.setQueryData(outboxKey, pending);
  }
}

export const messageQueries = {
  // Der Verlauf einer Konversation: ein Ausschnitt, der nach beiden Seiten wächst. `start` zählt nur, solange nichts geladen ist.
  history: (spaceId: string, conversationId: string, start: HistoryParam = {}) =>
    infiniteQueryOptions({
      queryKey: $api.queryOptions("get", MESSAGES_PATH, { params: { path: { spaceId, conversationId } } }).queryKey,
      queryFn: async ({ client, pageParam, signal }) => {
        const page = await fetchHistoryPage(spaceId, conversationId, pageParam, signal);
        settleStored(client, spaceId, conversationId, page);
        return page;
      },
      initialPageParam: start,
      getNextPageParam: (_lastPage: MessageList, pages: MessageList[]) => newerParam(pages),
      getPreviousPageParam: (_firstPage: MessageList, pages: MessageList[]) => olderParam(pages),
      // Events halten den Ausschnitt aktuell; neu geladen wird er nach einer Lücke oder Unterbrechung (src/lib/realtime), nicht nach Zeit.
      staleTime: Number.POSITIVE_INFINITY,
    }),
  detail: (spaceId: string, conversationId: string, messageId: string) =>
    queryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}", {
        params: { path: { spaceId, conversationId, messageId } },
      }),
    ),
  // Was gesendet, aber noch nicht bestätigt ist. Kein Abruf: Der Eintrag lebt nur im Cache, bis Antwort oder Event ihn ersetzen.
  outbox: (spaceId: string, conversationId: string) =>
    queryOptions({
      queryKey: ["outbox", spaceId, conversationId] as const,
      enabled: false,
      initialData: (): OutgoingMessage[] => [],
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: Number.POSITIVE_INFINITY,
    }),
};

export const messageKeys = {
  // Die Verläufe aller Konversationen.
  histories: () => ["get", MESSAGES_PATH] as const,
  // Die Verläufe der Konversationen eines Space.
  historiesOf: (spaceId: string) => ["get", MESSAGES_PATH, { params: { path: { spaceId } } }] as const,
};

// Stellt den Ausschnitt des Verlaufs auf die Seite um eine Stelle, wenn er sie nicht enthält: beim Öffnen und beim Sprung ans Ende.
export async function showHistoryAt(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  targetSeq: number,
  param: HistoryParam,
): Promise<void> {
  const historyKey = messageQueries.history(spaceId, conversationId).queryKey;
  if (coversSeq(queryClient.getQueryData(historyKey), targetSeq)) {
    return;
  }
  const history = { queryKey: historyKey, exact: true };
  await queryClient.cancelQueries(history);
  const before = cacheStamp(queryClient, historyKey);
  const page = await fetchHistoryPage(spaceId, conversationId, param);
  settleStored(queryClient, spaceId, conversationId, page);
  // Ein Abruf des alten Ausschnitts, der inzwischen begann, stellte ihn nach dem Umstellen wieder her: Er wird verworfen.
  const refetching = queryClient.isFetching(history) > 0;
  if (refetching) {
    void queryClient.cancelQueries(history);
  }
  // Was während des Abrufs zum Verlauf eintraf (eine Bearbeitung aus einem Event, auch außerhalb des alten Ausschnitts), kennt die Seite womöglich nicht: einmal neu laden.
  const heard = cacheStamp(queryClient, historyKey) !== before;
  // Eine Marke „veraltet“ (etwa von conversations.changed) nähme die Seite von Hand weg; sie bleibt, geladen wird beim Erscheinen oder nach der Liste.
  const stale = queryClient.getQueryState(historyKey)?.isInvalidated ?? false;
  queryClient.setQueryData(historyKey, { pages: [page], pageParams: [param] });
  if (heard || refetching) {
    void queryClient.invalidateQueries(history);
  } else if (stale) {
    void queryClient.invalidateQueries({ ...history, refetchType: "none" });
  }
}

// Wo die verlinkte Nachricht im Verlauf steht; null, wenn es sie für die Person nicht gibt. Eine Antwort trägt die Nummer ihres Threads: Im Verlauf steht ihre Ausgangsnachricht.
async function linkedSeq(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  messageId: string,
): Promise<number | null> {
  try {
    const message = await queryClient.ensureQueryData(messageQueries.detail(spaceId, conversationId, messageId));
    if (message.threadRootId === null) {
      return message.seq;
    }
    const root = messageQueries.detail(spaceId, conversationId, message.threadRootId);
    return (await queryClient.ensureQueryData(root)).seq;
  } catch (error) {
    if (hasErrorCode(error, "not_found") || hasErrorCode(error, "invalid_request")) {
      return null;
    }
    throw error;
  }
}

// Ob der Ausschnitt im Cache schon die Stelle enthält, an der der Verlauf öffnet: die verlinkte Nachricht, sonst die erste ungelesene, sonst das Ende.
export function historyOpensAt(
  queryClient: QueryClient,
  spaceId: string,
  conversation: Conversation,
  messageId: string | null,
): boolean {
  const history = queryClient.getQueryData(messageQueries.history(spaceId, conversation.id).queryKey);
  if (messageId !== null) {
    return findMessage(history, messageId) !== null;
  }
  return coversSeq(history, openingSeq(conversation));
}

// Holt den Ausschnitt, an dem der Verlauf öffnet. Eine verlinkte Nachricht, die es nicht mehr gibt, öffnet ihn wie ohne Link.
export async function openHistory(
  queryClient: QueryClient,
  spaceId: string,
  conversation: Conversation,
  messageId: string | null,
): Promise<void> {
  const anchorSeq = messageId === null ? null : await linkedSeq(queryClient, spaceId, conversation.id, messageId);
  await showHistoryAt(
    queryClient,
    spaceId,
    conversation.id,
    anchorSeq ?? openingSeq(conversation),
    startParam(conversation, anchorSeq),
  );
}

// Für den Loader eines Permalinks: der Thread, in dem die verlinkte Nachricht als Antwort steht. null: Sie steht im Verlauf, oder es gibt sie nicht; das klärt danach `preloadHistory`.
export async function linkedThreadRoot(
  queryClient: QueryClient,
  spaceId: string,
  conversation: Conversation,
  messageId: string,
): Promise<string | null> {
  if (conversation.membership === null) {
    return null;
  }
  try {
    const message = await queryClient.ensureQueryData(messageQueries.detail(spaceId, conversation.id, messageId));
    return message.threadRootId;
  } catch {
    return null;
  }
}

// Für die Loader: wärmt den Verlauf vor und sagt, ob es die verlinkte Nachricht gibt. Wo der Verlauf öffnet, entscheidet die Ansicht, wenn sie erscheint.
export async function preloadHistory(
  queryClient: QueryClient,
  spaceId: string,
  conversation: Conversation,
  messageId: string | null,
): Promise<boolean> {
  if (conversation.membership === null) {
    // Den Verlauf darf erst lesen, wer beigetreten ist.
    return true;
  }
  let anchorSeq: number | null = null;
  if (messageId !== null) {
    try {
      anchorSeq = await linkedSeq(queryClient, spaceId, conversation.id, messageId);
    } catch {
      // Den Fehler zeigt der Verlauf, der die Nachricht selbst noch einmal sucht.
      return true;
    }
    if (anchorSeq === null) {
      return false;
    }
  }
  await queryClient.prefetchInfiniteQuery(
    messageQueries.history(spaceId, conversation.id, startParam(conversation, anchorSeq)),
  );
  return true;
}
