import { infiniteQueryOptions, type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";
import { HISTORY_PAGE_SIZE } from "@/constants/chat";
import { $api, api } from "@/lib/api/client";
import { clientError, hasErrorCode } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import {
  coversSeq,
  findMessage,
  HISTORY_WINDOW,
  type History,
  type HistoryPage,
  type HistoryParam,
  historyEntry,
  openingSeq,
  startParam,
} from "@/lib/messages";
import { type OutgoingMessage, pendingOutgoing } from "@/lib/outbox";
import type { Conversation, MessageList } from "@/types";
import { cacheStamp } from "./changes";
import { ownMemberIdIn } from "./spaces";

const MESSAGES_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages" satisfies keyof paths;

// A page as the server returned it, with whether it is the first one.
export function pageOf(list: MessageList, param: HistoryParam): HistoryPage {
  return param.after === undefined && list.items.length < HISTORY_PAGE_SIZE ? { ...list, start: true } : list;
}

export async function fetchHistoryPage(
  spaceId: string,
  conversationId: string,
  param: HistoryParam,
  signal?: AbortSignal,
): Promise<HistoryPage> {
  const { data } = await api.GET(MESSAGES_PATH, {
    params: { path: { spaceId, conversationId }, query: { ...param, limit: HISTORY_PAGE_SIZE } },
    ...(signal === undefined ? {} : { signal }),
  });
  if (data === undefined) {
    throw clientError("unknown", "Response without body");
  }
  return pageOf(data, param);
}

// What a page of a slice (the history or a thread's replies) contains no longer waits for its confirmation in the
// slice's outbox. Even a message whose sending counts as failed here may have arrived; its entry then disappears
// instead of reappearing as soon as the slice no longer shows the message.
export function settleStored(queryClient: QueryClient, outboxKey: QueryKey, spaceId: string, page: HistoryPage): void {
  const outbox = queryClient.getQueryData<OutgoingMessage[]>(outboxKey);
  const ownMemberId = ownMemberIdIn(queryClient, spaceId);
  if (outbox === undefined || outbox.length === 0 || ownMemberId === null) {
    return;
  }
  const pending = pendingOutgoing(outbox, page.items, ownMemberId);
  if (pending.length < outbox.length) {
    queryClient.setQueryData(outboxKey, pending);
  }
}

// Whether the key is that of a conversation's history.
export function isHistoryKey(queryKey: QueryKey): boolean {
  return queryKey[1] === MESSAGES_PATH;
}

export const messageQueries = {
  // A conversation's history: a slice that grows in both directions, up to its limit of pages (HISTORY_WINDOW).
  // `start` counts only while nothing is loaded.
  history: (spaceId: string, conversationId: string, start: HistoryParam = {}) =>
    infiniteQueryOptions({
      queryKey: $api.queryOptions("get", MESSAGES_PATH, { params: { path: { spaceId, conversationId } } }).queryKey,
      queryFn: async ({ client, pageParam, signal }) => {
        const page = await fetchHistoryPage(spaceId, conversationId, pageParam, signal);
        settleStored(client, messageQueries.outbox(spaceId, conversationId).queryKey, spaceId, page);
        return page;
      },
      initialPageParam: start,
      ...HISTORY_WINDOW,
      // Events keep the slice current; it reloads after a gap or an interruption (src/lib/realtime), not after a time.
      staleTime: Number.POSITIVE_INFINITY,
    }),
  detail: (spaceId: string, conversationId: string, messageId: string) =>
    queryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}", {
        params: { path: { spaceId, conversationId, messageId } },
      }),
    ),
  // Read each time its dialog opens and never kept, since the first form sent decides (specification 3.25).
  form: (spaceId: string, conversationId: string, messageId: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/form", {
        params: { path: { spaceId, conversationId, messageId } },
      }),
      staleTime: 0,
      gcTime: 0,
    }),
  // What has been sent but not yet confirmed. No fetch: the entry lives only in the cache until the response or the
  // event replaces it.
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
  // The histories of all conversations.
  histories: () => ["get", MESSAGES_PATH] as const,
  // The histories of a Space's conversations.
  historiesOf: (spaceId: string) => ["get", MESSAGES_PATH, { params: { path: { spaceId } } }] as const,
};

// Moves a slice (the history of a conversation or the replies of a thread, under `sliceKey`) to the page around a
// position if the slice does not contain it: on opening and on jumping to the end. `fetchPage` fetches that page.
export async function showSliceAt(
  queryClient: QueryClient,
  sliceKey: QueryKey,
  targetSeq: number,
  param: HistoryParam,
  fetchPage: (param: HistoryParam) => Promise<HistoryPage>,
): Promise<void> {
  if (coversSeq(queryClient.getQueryData<History>(sliceKey), targetSeq)) {
    return;
  }
  const slice = { queryKey: sliceKey, exact: true };
  await queryClient.cancelQueries(slice);
  const before = cacheStamp(queryClient, sliceKey);
  const page = await fetchPage(param);
  // A fetch of the old slice that started in the meantime would restore it after the switch: it is discarded.
  const refetching = queryClient.isFetching(slice) > 0;
  if (refetching) {
    void queryClient.cancelQueries(slice);
  }
  // What arrived for the slice during the fetch (an edit from an event, even outside the old slice) may be unknown to
  // the page: reload once.
  const heard = cacheStamp(queryClient, sliceKey) !== before;
  // Writing the page by hand would remove a "stale" mark (for example from conversations.changed); it stays, and
  // loading happens when the slice appears or after the list.
  const stale = queryClient.getQueryState(sliceKey)?.isInvalidated ?? false;
  queryClient.setQueryData(sliceKey, { pages: [page], pageParams: [param] });
  if (heard || refetching) {
    void queryClient.invalidateQueries(slice);
  } else if (stale) {
    void queryClient.invalidateQueries({ ...slice, refetchType: "none" });
  }
}

// Moves the history's slice to the page around a position if the slice does not contain it.
export function showHistoryAt(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  targetSeq: number,
  param: HistoryParam,
): Promise<void> {
  const historyKey = messageQueries.history(spaceId, conversationId).queryKey;
  return showSliceAt(queryClient, historyKey, targetSeq, param, async (from) => {
    const page = await fetchHistoryPage(spaceId, conversationId, from);
    settleStored(queryClient, messageQueries.outbox(spaceId, conversationId).queryKey, spaceId, page);
    return page;
  });
}

// Where the linked message is in the history; null if it does not exist for the person. A reply that is only in its
// thread takes the number of its root message, which is what is in the history.
async function linkedSeq(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  messageId: string,
): Promise<number | null> {
  try {
    const message = await queryClient.ensureQueryData(messageQueries.detail(spaceId, conversationId, messageId));
    const placed = historyEntry(message);
    if (placed !== null || message.threadRootId === null) {
      return placed?.seq ?? message.seq;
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

// Whether the slice in the cache already contains the position where the history opens: the linked message, otherwise
// the first unread one, otherwise the end.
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
  return coversSeq(history, openingSeq(conversation), conversation.expiredSeq ?? 0);
}

// Fetches the slice at which the history opens. A linked message that no longer exists opens it as if there were no
// link.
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

// For a permalink's loader: the thread in which the linked message is a reply. null: it is in the history, as a reply
// that was also sent there is, or it does not exist; `preloadHistory` settles that afterwards.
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
    return historyEntry(message) === null ? message.threadRootId : null;
  } catch {
    return null;
  }
}

// For the loaders: warms up the history and says whether the linked message exists. The view decides where the history
// opens when it appears.
export async function preloadHistory(
  queryClient: QueryClient,
  spaceId: string,
  conversation: Conversation,
  messageId: string | null,
): Promise<boolean> {
  if (conversation.membership === null) {
    // Only someone who has joined may read the history.
    return true;
  }
  let anchorSeq: number | null = null;
  if (messageId !== null) {
    try {
      anchorSeq = await linkedSeq(queryClient, spaceId, conversation.id, messageId);
    } catch {
      // The history shows the error; it looks up the message once more itself.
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
