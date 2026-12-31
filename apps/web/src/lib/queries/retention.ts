import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";
import { EXPIRY_RELOAD_PACE_MS } from "@/constants/chat";
import { spaceMentions, spaceThreads, spaceUnread } from "@/lib/conversations";
import type { History } from "@/lib/messages";
import { afterExpiry, isSaidUntil, showsExpired, withoutExpired } from "@/lib/retention";
import type { ConversationFileList, Schema, Thread } from "@/types";
import { acknowledgementKeys } from "./acknowledgements";
import { mentionsMayBeGone, reloadActivitySoon } from "./activity";
import { isObserved, noteChange, reloadAfterFetch, reloadShownOrDrop, writeKeepingStale } from "./changes";
import { conversationFileKeys } from "./conversation-files";
import { messageVersionKeys } from "./message-versions";
import { messageQueries } from "./messages";
import { applyExpiredSeq, applyPinCount, reloadConversation, reloadUnreadSoon, showsList, spaceOfKey } from "./sync";
import { threadKeys, threadQueries } from "./threads";
import { unreadQueries } from "./unread";

type Expiry = Schema<"MessagesExpiredEvent">;

interface Due {
  expiry: Expiry;
  // The person had not read some of what is gone.
  unread: boolean;
  // What is shown of a history or a thread and only the server knows in full.
  open: Map<string, QueryKey>;
}

// The conversations whose lists reload shortly.
const due = new Map<string, Due>();

// Retention has removed messages of a conversation, everything said up to a moment (specification 3.35, 5.8): they go
// from the history and the threads at once. What else may show them (pins, files, threads, saved messages, the
// activity, a search) goes where nobody looks at it and reloads where somebody does.
export function applyExpiry(queryClient: QueryClient, expiry: Expiry): void {
  const { spaceId, conversationId, seq, saidUntil, pinCount } = expiry;
  const key = `${spaceId}:${conversationId}`;
  const scheduled = due.get(key);
  const open = scheduled?.open ?? new Map<string, QueryKey>();
  const unread = applyExpiredSeq(queryClient, spaceId, conversationId, seq);
  applyPinCount(queryClient, spaceId, conversationId, pinCount, { listed: false });

  const cache = queryClient.getQueryCache();
  const slices = [
    { queryKey: messageQueries.history(spaceId, conversationId).queryKey },
    ...cache.findAll({ queryKey: threadKeys.repliesIn(spaceId, conversationId) }),
  ];
  for (const { queryKey } of slices) {
    if (expireSlice(queryClient, queryKey, saidUntil)) {
      open.set(JSON.stringify(queryKey), queryKey);
    }
  }
  for (const { queryKey } of cache.findAll({ queryKey: threadKeys.detailsIn(spaceId, conversationId) })) {
    if (expireThread(queryClient, queryKey, saidUntil)) {
      open.set(JSON.stringify(queryKey), queryKey);
    }
  }
  for (const queryKey of listsWith(queryClient, expiry)) {
    if (!isObserved(queryClient, queryKey)) {
      reloadShownOrDrop(queryClient, queryKey);
    }
  }

  due.set(key, { expiry, unread: unread || scheduled?.unread === true, open });
  if (scheduled === undefined) {
    setTimeout(() => reloadDue(queryClient, key), EXPIRY_RELOAD_PACE_MS * (0.5 + Math.random() / 2));
  }
}

// Takes the messages out of a slice that is shown; true if the server has to say what is left there. One that nobody
// shows goes, and loads fresh the next time.
function expireSlice(queryClient: QueryClient, sliceKey: QueryKey, saidUntil: string): boolean {
  const slice = queryClient.getQueryData<History>(sliceKey);
  const { history, open } = slice === undefined ? { history: slice, open: false } : withoutExpired(slice, saidUntil);
  if (history === slice && !open) {
    // Whoever is fetching it, or a page next to it, right now may get the messages still (as placeInto).
    noteChange(queryClient, sliceKey);
    reloadAfterFetch(queryClient, sliceKey);
    return false;
  }
  if (!isObserved(queryClient, sliceKey)) {
    reloadShownOrDrop(queryClient, sliceKey);
    return false;
  }
  if (history !== slice) {
    writeKeepingStale(queryClient, sliceKey, () => queryClient.setQueryData(sliceKey, history));
  }
  reloadAfterFetch(queryClient, sliceKey);
  return open;
}

// The same for a thread as the person sees it. One that is gone altogether says so where it is open.
function expireThread(queryClient: QueryClient, detailKey: QueryKey, saidUntil: string): boolean {
  const thread = queryClient.getQueryData<Thread>(detailKey);
  const root = thread === undefined ? null : afterExpiry(thread.root, saidUntil);
  if (
    thread === undefined ||
    (root === thread.root && (root.thread === null || !isSaidUntil(root.createdAt, saidUntil)))
  ) {
    reloadAfterFetch(queryClient, detailKey);
    return false;
  }
  if (!isObserved(queryClient, detailKey)) {
    reloadShownOrDrop(queryClient, detailKey);
    return false;
  }
  if (root === null) {
    void queryClient.resetQueries({ queryKey: detailKey, exact: true });
    return false;
  }
  writeKeepingStale(queryClient, detailKey, () => queryClient.setQueryData<Thread>(detailKey, { ...thread, root }));
  reloadAfterFetch(queryClient, detailKey);
  return true;
}

// Whatever else in the cache shows a message that is gone. A list that loads right now may get one still: it is among
// them if it did so before.
function listsWith(queryClient: QueryClient, { spaceId, conversationId, saidUntil }: Expiry): QueryKey[] {
  const cache = queryClient.getQueryCache();
  const files = cache
    .findAll({ queryKey: conversationFileKeys.of(spaceId, conversationId) })
    .filter(({ queryKey }) =>
      queryClient
        .getQueryData<InfiniteData<ConversationFileList>>(queryKey)
        ?.pages.some((page) => page.items.some((entry) => isSaidUntil(entry.sentAt, saidUntil))),
    );
  // They do not say when the message was written: the server knows whether it is still there.
  const ofMessages = [messageVersionKeys.in(spaceId, conversationId), acknowledgementKeys.in(spaceId, conversationId)];
  const attached = ofMessages.flatMap((queryKey) => cache.findAll({ queryKey }));
  const own = new Set(
    [
      messageQueries.history(spaceId, conversationId).queryKey,
      ...cache.findAll({ queryKey: threadKeys.repliesIn(spaceId, conversationId) }).map((query) => query.queryKey),
      ...cache.findAll({ queryKey: threadKeys.detailsIn(spaceId, conversationId) }).map((query) => query.queryKey),
    ].map((queryKey) => JSON.stringify(queryKey)),
  );
  const others = cache.findAll({
    predicate: (query) =>
      spaceOfKey(query.queryKey) === spaceId &&
      !own.has(JSON.stringify(query.queryKey)) &&
      showsExpired(query.state.data, conversationId, saidUntil),
  });
  return [...files, ...attached, ...others].map((query) => query.queryKey);
}

function reloadDue(queryClient: QueryClient, key: string): void {
  const entry = due.get(key);
  due.delete(key);
  if (entry === undefined) {
    return;
  }
  const { expiry, unread, open } = entry;
  const { spaceId, conversationId } = expiry;
  for (const queryKey of [...open.values(), ...listsWith(queryClient, expiry)]) {
    reloadShownOrDrop(queryClient, queryKey);
  }
  // Threads the person follows count what is new in them, and the marks in the history do.
  reloadShownOrDrop(queryClient, threadQueries.inConversation(spaceId, conversationId).queryKey);
  if (unread && showsList(queryClient, spaceId)) {
    // Which of the unread messages mention the person, only the server says. If it fails, the list reloads.
    reloadConversation(queryClient, spaceId, conversationId).catch(() => {});
  }
  const counts = queryClient.getQueryData(unreadQueries.counts().queryKey);
  if (spaceUnread(counts, spaceId) + spaceMentions(counts, spaceId) + spaceThreads(counts, spaceId) > 0) {
    reloadUnreadSoon(queryClient);
  }
  if (mentionsMayBeGone(queryClient, spaceId)) {
    reloadActivitySoon(queryClient, spaceId, { mentions: true });
  }
}
