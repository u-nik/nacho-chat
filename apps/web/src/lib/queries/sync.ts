import {
  type InfiniteData,
  isCancelledError,
  type Query,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { withOwnAcknowledgement } from "@/lib/acknowledgements";
import { wasAltered } from "@/lib/activity";
import { hasErrorCode } from "@/lib/api/errors";
import { carriedFiles, endMoved, withMessageFiles } from "@/lib/conversation-files";
import {
  countMessage,
  expired,
  levelled,
  mentionTotal,
  mutedTotal,
  pinned,
  spaceMuted,
  spaceThreads,
  spaceUnread,
  starred,
  unreadTotal,
  withAllRead,
  withConversation,
  withExpiry,
  withFavorite,
  withNotificationLevel,
  withoutConversation,
  withPinCount,
  withReadState,
  withReadTakenBack,
  withSeen,
  withSpaceThreads,
  withSpaceUnread,
} from "@/lib/conversations";
import { groupsToldBy, mentionedThroughGroups } from "@/lib/groups";
import { type MemberLook, showsMember, withMember } from "@/lib/members";
import {
  findMessage,
  type History,
  historyEntry,
  newerMessage,
  placeMessage,
  threadEntry,
  withRepliedMessage,
} from "@/lib/messages";
import { type OutgoingMessage, settled } from "@/lib/outbox";
import { seesWholeSpace } from "@/lib/permissions";
import { withPinnedMessage } from "@/lib/pins";
import { withOwnChange } from "@/lib/reactions";
import { withSavedMessage } from "@/lib/saved";
import { isSelfDeleting } from "@/lib/self-deleting";
import type {
  AcknowledgementChange,
  Conversation,
  ConversationFileList,
  ConversationList,
  Message,
  NotificationLevel,
  ReactionChange,
  SavedMessageList,
  Thread,
} from "@/types";
import { activityQueries, applyActivityMessage, mentionsMayBeGone, reloadActivitySoon } from "./activity";
import { cacheStamp, isObserved, noteChange, reloadAfterFetch, reloadShownOrDrop, writeKeepingStale } from "./changes";
import { conversationFileKeys } from "./conversation-files";
import { conversationKeys, conversationQueries } from "./conversations";
import { applyDirect } from "./directs";
import { groupQueries } from "./groups";
import { memberKeys, memberQueries } from "./members";
import { messageVersionQueries } from "./message-versions";
import { isHistoryKey, messageQueries } from "./messages";
import { pinQueries } from "./pins";
import { savedKeys } from "./saved";
import { ownMemberIdIn, ownRoleIn } from "./spaces";
import { threadKeys, threadQueries } from "./threads";
import { unreadQueries } from "./unread";
import { countUnread, reloadUnreadPaced, writeUnread } from "./unread-counts";

// The single place that writes messages, read states and conversations into the cache: for the responses to the
// client's own calls and for events (src/lib/realtime). Both arrive in any order and therefore run through the same
// code.

// A Space's list counts only while someone shows it: then events and fetches keep it complete.
function shownList(queryClient: QueryClient, spaceId: string): ConversationList | undefined {
  const listKey = conversationQueries.list(spaceId).queryKey;
  return isObserved(queryClient, listKey) ? queryClient.getQueryData(listKey) : undefined;
}

// Nobody reloads a list that nobody shows; it may have been missing a conversation for a long time. Instead of being
// updated, it is dropped: whoever shows the Space again loads it fresh.
export function forgetList(queryClient: QueryClient, spaceId: string): void {
  const listKey = conversationQueries.list(spaceId).queryKey;
  if ((queryClient.getQueryState(listKey)?.fetchStatus ?? "idle") !== "idle") {
    // A loader is fetching it right now or waiting for the network to do so: its response may not know about the
    // change. Discarding it would abort its fetch.
    reloadAfterFetch(queryClient, listKey);
    return;
  }
  queryClient.removeQueries({ queryKey: listKey, exact: true, type: "inactive" });
}

// A Space's counter is the sum over its conversations; if someone shows their list, the counter follows it. `message`:
// the list has changed because of somebody else's new message (writeUnread).
function adoptList(
  queryClient: QueryClient,
  spaceId: string,
  list: ConversationList,
  { message = false }: { message?: boolean } = {},
): void {
  // Counters first, then the list: if watchMuting reloads the counters along with the list, writeUnread does not take
  // this fetch for an older one, and no later write removes their "stale" mark.
  writeUnread(
    queryClient,
    unreadQueries.counts().queryKey,
    (counts) =>
      withSpaceUnread(counts, spaceId, unreadTotal(list.items), mentionTotal(list.items), mutedTotal(list.items)),
    { message },
  );
  const listKey = conversationQueries.list(spaceId).queryKey;
  queryClient.setQueryData(listKey, list);
  reloadAfterFetch(queryClient, listKey);
}

export function reloadUnread(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: unreadQueries.counts().queryKey, exact: true });
}

// Whether a Space's list counts: only then does its counter follow the list; otherwise whoever hears of a change they
// cannot recompute themselves fetches the counter again.
export function showsList(queryClient: QueryClient, spaceId: string): boolean {
  return shownList(queryClient, spaceId) !== undefined;
}

// Writes a message into a loaded slice: the history of a conversation or the replies of a thread. If the message does
// not attach without a gap, the slice reloads.
function placeInto(
  queryClient: QueryClient,
  sliceKey: QueryKey,
  message: Message,
  created: boolean,
  knownLastSeq: number | null,
  expiredSeq?: number,
): void {
  const slice = queryClient.getQueryData<History>(sliceKey);
  const placement = placeMessage(slice, message, knownLastSeq, expiredSeq);
  // An edit outside the slice is written too, even though it does not change the slice: whoever is fetching a page
  // right now sees from the cache's state that their response may not know about the edit.
  if (placement.history !== undefined && (placement.history !== slice || !created)) {
    writeKeepingStale(queryClient, sliceKey, () => queryClient.setQueryData(sliceKey, placement.history));
    if (!created) {
      // Paging fetches a new message later because `lastSeq` knows it; an edit would be lost silently.
      reloadAfterFetch(queryClient, sliceKey);
    }
  } else if (slice === undefined && !created) {
    // No slice is there yet. Whoever is fetching it right now may not know about the edit: the fetch through the query
    // counts as stale afterwards, the fetch by hand sees it from the cache's state.
    noteChange(queryClient, sliceKey);
    reloadAfterFetch(queryClient, sliceKey);
  }
  if (placement.reload) {
    void queryClient.invalidateQueries({ queryKey: sliceKey, exact: true });
  }
}

// The client's own message is confirmed: it no longer waits in the outbox.
function settleOutgoing(queryClient: QueryClient, outboxKey: QueryKey, clientId: string): void {
  if (queryClient.getQueryData(outboxKey) !== undefined) {
    queryClient.setQueryData<OutgoingMessage[]>(outboxKey, (outbox) =>
      outbox === undefined ? outbox : settled(outbox, clientId),
    );
  }
}

// A reply sits in its thread; in the conversation's history, and unread there, only if it was also sent to it
// (applyMessage). What changes on the thread as a result (number of replies, unread) comes with the root message and
// `threads.changed`.
function applyReply(
  queryClient: QueryClient,
  spaceId: string,
  message: Message,
  rootId: string,
  created: boolean,
  own: boolean,
): void {
  const conversationId = message.conversationId;
  // How far the thread reached before this reply, as far as somebody has it open: a slice that ends earlier (opened
  // at a linked reply) is not missing anything then, paging loads the rest.
  const thread = queryClient.getQueryData(threadQueries.detail(spaceId, conversationId, rootId).queryKey);
  const knownLastSeq = thread === undefined ? null : (thread.root.thread?.lastReplySeq ?? 0);
  placeInto(
    queryClient,
    threadQueries.replies(spaceId, conversationId, rootId).queryKey,
    threadEntry(message),
    created,
    knownLastSeq,
  );
  if (own) {
    settleOutgoing(queryClient, threadQueries.outbox(spaceId, conversationId, rootId).queryKey, message.clientId);
  }
}

// A changed message may be the root message of a thread that someone shows or lists in the "Threads" view.
function applyRoot(queryClient: QueryClient, spaceId: string, message: Message): void {
  const detailKey = threadQueries.detail(spaceId, message.conversationId, message.id).queryKey;
  if (queryClient.getQueryData(detailKey) !== undefined) {
    writeKeepingStale(queryClient, detailKey, () =>
      queryClient.setQueryData(detailKey, (thread) =>
        thread === undefined ? thread : { ...thread, root: newerMessage(thread.root, message) },
      ),
    );
    reloadAfterFetch(queryClient, detailKey);
  }
  const listKey = threadQueries.list(spaceId).queryKey;
  const listed = queryClient.getQueryData(listKey);
  if (listed?.pages.some((page) => page.items.some((thread) => thread.root.id === message.id))) {
    writeKeepingStale(queryClient, listKey, () =>
      queryClient.setQueryData(listKey, {
        ...listed,
        pages: listed.pages.map((page) => ({
          ...page,
          items: page.items.map((thread) =>
            thread.root.id === message.id ? { ...thread, root: newerMessage(thread.root, message) } : thread,
          ),
        })),
      }),
    );
    reloadAfterFetch(queryClient, listKey);
  }
}

// A changed message may be one that replies in the history hang on, which name it.
function applyReplied(queryClient: QueryClient, spaceId: string, message: Message): void {
  const historyKey = messageQueries.history(spaceId, message.conversationId).queryKey;
  const history = queryClient.getQueryData<History>(historyKey);
  const next = withRepliedMessage(history, message);
  if (next !== history) {
    writeKeepingStale(queryClient, historyKey, () => queryClient.setQueryData(historyKey, next));
    reloadAfterFetch(queryClient, historyKey);
  }
}

// The followed threads of a conversation, from which its history marks unread replies, are no longer what the server
// would say. Whoever shows them reloads them; otherwise they are dropped instead of marking the wrong messages for a
// moment the next time the conversation opens.
export function reloadThreadsOf(queryClient: QueryClient, spaceId: string, conversationId: string): void {
  reloadShownOrDrop(queryClient, threadQueries.inConversation(spaceId, conversationId).queryKey);
}

// A changed message may be listed among its conversation's pins.
function applyPinned(queryClient: QueryClient, spaceId: string, message: Message): void {
  const listKey = pinQueries.list(spaceId, message.conversationId).queryKey;
  const listed = queryClient.getQueryData(listKey);
  const next = withPinnedMessage(listed, message);
  if (next !== undefined && next !== listed) {
    writeKeepingStale(queryClient, listKey, () => queryClient.setQueryData(listKey, next));
    reloadAfterFetch(queryClient, listKey);
  }
}

// A new, changed or deleted message brings files to the lists of its conversation's files, or takes them. `concerned`:
// whether it can do so at all, unlike a reaction or a new message without a file.
function applyFiles(queryClient: QueryClient, spaceId: string, message: Message, concerned: boolean): void {
  const lists = { queryKey: conversationFileKeys.of(spaceId, message.conversationId) };
  for (const { queryKey } of queryClient.getQueryCache().findAll(lists)) {
    const listed = queryClient.getQueryData<InfiniteData<ConversationFileList>>(queryKey);
    const next = withMessageFiles(listed, conversationFileKeys.filterOf(queryKey), message);
    if (next !== listed) {
      writeKeepingStale(queryClient, queryKey, () => queryClient.setQueryData(queryKey, next));
    }
    if (listed !== undefined && next !== undefined && endMoved(listed, next)) {
      void queryClient.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false });
    }
    // A list that is loading right now may be from before the message: it brings a file back that has just gone, or
    // lacks one that has just come.
    if (next !== listed || concerned) {
      reloadAfterFetch(queryClient, queryKey);
    }
  }
}

// A changed message may be one the person saved: the "Saved" view shows it as it is now.
function applySaved(queryClient: QueryClient, spaceId: string, message: Message): void {
  for (const { queryKey } of queryClient.getQueryCache().findAll({ queryKey: savedKeys.listsOf(spaceId) })) {
    const listed = queryClient.getQueryData<InfiniteData<SavedMessageList>>(queryKey);
    const next = withSavedMessage(listed, message);
    if (next !== undefined && next !== listed) {
      writeKeepingStale(queryClient, queryKey, () => queryClient.setQueryData(queryKey, next));
      reloadAfterFetch(queryClient, queryKey);
    }
  }
}

// An edit adds what the message said before to its history. The list is there only while its dialog is open.
function applyVersions(queryClient: QueryClient, spaceId: string, message: Message, before: Message | null): void {
  if (before?.editedAt !== message.editedAt) {
    void queryClient.invalidateQueries({
      queryKey: messageVersionQueries.list(spaceId, message.conversationId, message.id).queryKey,
      exact: true,
    });
  }
}

// A changed message may be one the activity lists: a reaction of somebody else to one of the person's own, an edit or
// deletion that took something from it, or an edit that names somebody whom a keyword had notified, which makes their
// notification a mention. None of these comes with a notification.
function applyActivity(
  queryClient: QueryClient,
  spaceId: string,
  message: Message,
  before: Message | null,
  change: ReactionChange | undefined,
  acknowledgement: AcknowledgementChange | undefined,
  ownMemberId: string | null,
): void {
  applyActivityMessage(queryClient, spaceId, message);
  const reactedByOther = change !== undefined && change.memberId !== ownMemberId && message.author.id === ownMemberId;
  const altered = wasAltered(message, before, change !== undefined || acknowledgement !== undefined);
  if (reactedByOther || altered) {
    const named = message.mentions.some((member) => member.id === ownMemberId);
    reloadActivitySoon(queryClient, spaceId, {
      mentions: altered && (named || mentionsMayBeGone(queryClient, spaceId)),
    });
  }
}

// What is pinned has changed: the list reloads where shown, otherwise the next time it is.
export function pinsChanged(queryClient: QueryClient, spaceId: string, conversationId: string): void {
  void queryClient.invalidateQueries({ queryKey: pinQueries.list(spaceId, conversationId).queryKey, exact: true });
}

// A pin event (`MessageEvent.pin`): the header takes the conversation's new number, and its list reloads, unless the
// caller sees to it (`listed`).
export function applyPinCount(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  count: number,
  { listed = true }: { listed?: boolean } = {},
): void {
  const list = shownList(queryClient, spaceId);
  if (list === undefined) {
    forgetList(queryClient, spaceId);
  } else {
    const next = withPinCount(list, conversationId, count);
    if (next !== undefined && next !== list) {
      const listKey = conversationQueries.list(spaceId).queryKey;
      writeKeepingStale(queryClient, listKey, () => queryClient.setQueryData(listKey, next));
      reloadAfterFetch(queryClient, listKey);
    }
  }
  const detailKey = conversationQueries.detail(spaceId, conversationId).queryKey;
  if (queryClient.getQueryData(detailKey) !== undefined) {
    writeKeepingStale(queryClient, detailKey, () =>
      queryClient.setQueryData(detailKey, (conversation) =>
        conversation === undefined ? conversation : pinned(conversation, count),
      ),
    );
    reloadAfterFetch(queryClient, detailKey);
  }
  if (listed) {
    pinsChanged(queryClient, spaceId, conversationId);
  }
}

// The thread from the response to one of the person's own actions (follow, read). What depends on it reloads: the
// "Threads" view, the marks in the conversation's history and the Space's counter.
export function adoptThread(queryClient: QueryClient, spaceId: string, thread: Thread): void {
  const detailKey = threadQueries.detail(spaceId, thread.root.conversationId, thread.root.id).queryKey;
  queryClient.setQueryData(detailKey, (current) =>
    current === undefined ? thread : { ...thread, root: newerMessage(current.root, thread.root) },
  );
  reloadAfterFetch(queryClient, detailKey);
  void queryClient.invalidateQueries({ queryKey: threadQueries.list(spaceId).queryKey, exact: true });
  reloadThreadsOf(queryClient, spaceId, thread.root.conversationId);
  reloadUnread(queryClient);
  reloadActivitySoon(queryClient, spaceId, {
    mentions: thread.unreadCount > 0 || mentionsMayBeGone(queryClient, spaceId),
  });
}

// The person no longer follows the thread; the response to that carries nothing. What notified them there through a
// group or a keyword goes with following (the server marks it read).
export function dropThreadFollow(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  rootId: string,
): void {
  const thread = queryClient.getQueryData(threadQueries.detail(spaceId, conversationId, rootId).queryKey);
  if (thread !== undefined) {
    adoptThread(queryClient, spaceId, { ...thread, following: false, unreadCount: 0, noticeSeq: null });
  }
}

// A message the cache may show in an old state: the history of its conversation and its thread reload.
export function reloadMessage(
  queryClient: QueryClient,
  spaceId: string,
  message: Pick<Message, "id" | "conversationId" | "threadRootId">,
): void {
  const { conversationId, threadRootId } = message;
  const stale = [
    messageQueries.history(spaceId, conversationId).queryKey,
    threadQueries.detail(spaceId, conversationId, message.id).queryKey,
    ...(threadRootId === null
      ? []
      : [
          threadQueries.replies(spaceId, conversationId, threadRootId).queryKey,
          threadQueries.detail(spaceId, conversationId, threadRootId).queryKey,
        ]),
  ];
  for (const queryKey of stale) {
    void queryClient.invalidateQueries({ queryKey, exact: true });
  }
}

// The message as the cache currently knows it: as a reply in its thread, in its conversation's history or as the root
// message of an open thread.
export function cachedMessage(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  messageId: string,
  threadRootId: string | null,
): Message | null {
  const reply =
    threadRootId === null
      ? null
      : findMessage(
          queryClient.getQueryData<History>(threadQueries.replies(spaceId, conversationId, threadRootId).queryKey),
          messageId,
        );
  return (
    reply ??
    findMessage(
      queryClient.getQueryData<History>(messageQueries.history(spaceId, conversationId).queryKey),
      messageId,
    ) ??
    queryClient.getQueryData(threadQueries.detail(spaceId, conversationId, messageId).queryKey)?.root ??
    null
  );
}

// A new (`created`), edited or deleted message, including one whose reactions or thread changed. For a reaction,
// `change` names who added or removed it, and `acknowledgement` who acknowledged the message or took that back.
export function applyMessage(
  queryClient: QueryClient,
  spaceId: string,
  incoming: Message,
  created: boolean,
  change?: ReactionChange,
  acknowledgement?: AcknowledgementChange,
): void {
  const ownMemberId = ownMemberIdIn(queryClient, spaceId);
  const before = cachedMessage(queryClient, spaceId, incoming.conversationId, incoming.id, incoming.threadRootId);
  const message = withOwnAcknowledgement(
    withOwnChange(incoming, change, ownMemberId, before),
    acknowledgement,
    ownMemberId,
  );
  const own = message.author.id === ownMemberId;
  // The response to one's own change and the event about an earlier one arrive in any order.
  const newest = before === null ? message : newerMessage(before, message);
  const onlyCounts = change !== undefined || acknowledgement !== undefined;
  applyFiles(queryClient, spaceId, newest, !onlyCounts && (!created || carriedFiles(newest).length > 0));
  if (!created) {
    applyPinned(queryClient, spaceId, message);
    applySaved(queryClient, spaceId, message);
    applyVersions(queryClient, spaceId, message, before);
    applyActivity(queryClient, spaceId, message, before, change, acknowledgement, ownMemberId);
  } else if (own) {
    // Whoever writes has read what came before.
    reloadActivitySoon(queryClient, spaceId, { mentions: mentionsMayBeGone(queryClient, spaceId) });
  }
  if (message.threadRootId !== null) {
    applyReply(queryClient, spaceId, message, message.threadRootId, created, own);
  }
  const conversationId = message.conversationId;
  const historyKey = messageQueries.history(spaceId, conversationId).queryKey;
  // A pod of the previous release does not say that a reply is in the history as well.
  const known = findMessage(queryClient.getQueryData<History>(historyKey), message.id);
  const placed = historyEntry(message) ?? known;
  if (placed === null) {
    return;
  }
  const listKey = conversationQueries.list(spaceId).queryKey;
  const list = shownList(queryClient, spaceId);
  const conversation = list?.items.find((entry) => entry.id === conversationId);

  placeInto(
    queryClient,
    historyKey,
    { ...message, seq: placed.seq },
    created,
    conversation?.lastSeq ?? null,
    conversation?.expiredSeq,
  );
  applyDirect(queryClient, spaceId, { ...message, seq: placed.seq }, conversation);
  if (created && message.threadRootId !== null) {
    // Another pod's change to the message it answers may have arrived before the reply, which then names its old state.
    const root = cachedMessage(queryClient, spaceId, conversationId, message.threadRootId, null);
    if (root !== null) {
      applyReplied(queryClient, spaceId, root);
    }
  }
  if (own && message.threadRootId === null) {
    settleOutgoing(queryClient, messageQueries.outbox(spaceId, conversationId).queryKey, message.clientId);
  }

  if (!created) {
    applyRoot(queryClient, spaceId, message);
    applyReplied(queryClient, spaceId, message);
    return;
  }
  // A group mention counts as a mention of its members (specification 3.21); without the Space's groups as they are now,
  // only the server knows whether the person is one of them. A guest belongs to no group and loads none (3.3).
  const groupsKey = groupQueries.list(spaceId).queryKey;
  const role = ownRoleIn(queryClient, spaceId);
  const throughGroup =
    own || (role !== null && !seesWholeSpace(role))
      ? false
      : mentionedThroughGroups(
          queryClient.getQueryData(groupsKey),
          groupsToldBy(message),
          queryClient.getQueryState(groupsKey)?.isInvalidated ?? false,
        );
  const mentioned =
    message.mentionsAll || message.mentions.some((member) => member.id === ownMemberId) || throughGroup === true;
  // Whom a self-deleting message names, it says to nobody (specification 3.7): the server counts it all the same.
  const untold = !own && isSelfDeleting(message);
  if ((throughGroup === null || untold) && !mentioned) {
    void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
    reloadUnreadSoon(queryClient);
  }
  const muted = spaceMuted(queryClient.getQueryData(unreadQueries.counts().queryKey), spaceId);
  // What an application wrote for the person, or they wrote in a thread, leaves what they have not read before it unread.
  const passesOnly = message.via != null || message.threadRootId !== null;
  const counted = countMessage(list, conversationId, placed.seq, own, mentioned, muted, passesOnly);
  switch (counted.kind) {
    case "listed":
      if (counted.list !== list) {
        // The person's own message may have read what came before it: that does not wait.
        adoptList(queryClient, spaceId, counted.list, { message: !own });
      }
      return;
    case "missing":
      // The message of a new conversation arrives before the event that announces it (`conversations.changed`).
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
      reloadUnread(queryClient);
      return;
    case "unlisted":
      forgetList(queryClient, spaceId);
      if (counted.unread > 0) {
        // Without the Space's list, its counters can only be updated in place or fetched again.
        countUnread(queryClient, unreadQueries.counts().queryKey, spaceId, counted.mentions);
      } else if (own) {
        // With the person's own message (from another tab), the read state moves to the end: what was unread there no
        // longer counts, and only the server knows how much that was.
        reloadUnread(queryClient);
      }
      return;
    case "uncertain":
      forgetList(queryClient, spaceId);
      reloadUnreadSoon(queryClient);
      return;
  }
}

// Asks for the counters again, once for everything that arrives until then: otherwise every message in a busy muted
// conversation would ask.
export function reloadUnreadSoon(queryClient: QueryClient): void {
  reloadUnreadPaced(queryClient, unreadQueries.counts().queryKey);
}

// The level the person has chosen for a conversation, from the response to their own choice: it changes what counts as
// unread in the Space.
export function applyNotificationLevel(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  level: NotificationLevel,
): void {
  // The activity shows nothing from a muted conversation.
  reloadActivitySoon(queryClient, spaceId, { mentions: true });
  changeList(queryClient, spaceId, (list) => withNotificationLevel(list, conversationId, level));
  changeDetail(queryClient, spaceId, conversationId, (conversation) => levelled(conversation, level));
}

// Whether the person has marked a conversation with a star, from the response to their own choice (specification 3.24).
export function applyFavorite(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  favorite: boolean,
): void {
  changeList(queryClient, spaceId, (list) => withFavorite(list, conversationId, favorite));
  changeDetail(queryClient, spaceId, conversationId, (conversation) => starred(conversation, favorite));
}

// What the person has chosen for a conversation, in the one loaded by itself.
function changeDetail(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  change: (conversation: Conversation) => Conversation,
): void {
  const detailKey = conversationQueries.detail(spaceId, conversationId).queryKey;
  if (queryClient.getQueryData(detailKey) === undefined) {
    // Nothing loaded yet: a single fetch in flight started before the choice and is made again.
    void queryClient.invalidateQueries({ queryKey: detailKey, exact: true });
    return;
  }
  // A single fetch still in flight started before the choice and would bring back what was before it.
  const fetching = queryClient.isFetching({ queryKey: detailKey, exact: true }) > 0;
  if (fetching) {
    void queryClient.cancelQueries({ queryKey: detailKey, exact: true });
  }
  queryClient.setQueryData(detailKey, (conversation) =>
    conversation === undefined ? conversation : change(conversation),
  );
  if (fetching) {
    // What it would have brought besides (a concurrent `conversation.changed`: name, archive) is fetched by a new fetch
    // that knows the choice, into the list as well. If that fails, the list reloads (reloadConversation).
    reloadConversation(queryClient, spaceId, conversationId).catch(() => {});
  }
}

// A conversation's read state, from the client's own call or from another device. `mentionCount`: in how many of the
// unread messages the person is mentioned afterwards.
export function applyReadState(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  lastReadSeq: number,
  mentionCount?: number,
): void {
  const list = shownList(queryClient, spaceId);
  reloadActivitySoon(queryClient, spaceId, {
    // A state that was set back makes mentions unread again.
    mentions: (mentionCount ?? 0) > 0 || mentionsMayBeGone(queryClient, spaceId),
  });
  if (list === undefined) {
    forgetList(queryClient, spaceId);
    reloadUnread(queryClient);
    return;
  }
  const next = withReadState(list, conversationId, lastReadSeq, mentionCount);
  if (next !== undefined && next !== list) {
    adoptList(queryClient, spaceId, next);
  }
}

// Up to where another participant has seen the person's own direct messages (`seen.updated`), or the person themselves
// (`memberId` null), from their own report.
export function applySeen(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  memberId: string | null,
  lastSeenSeq: number,
): void {
  const list = shownList(queryClient, spaceId);
  if (list === undefined) {
    forgetList(queryClient, spaceId);
    return;
  }
  const others = list.items.find((entry) => entry.id === conversationId)?.membership?.seen?.others;
  if (memberId !== null && !others?.some((entry) => entry.memberId === memberId)) {
    // Somebody the list does not name yet: the event can be from before they switched it off, or the list from before
    // the person switched it on. Only the server knows.
    reloadConversation(queryClient, spaceId, conversationId).catch(() => {});
    return;
  }
  const next = withSeen(list, conversationId, memberId, lastSeenSeq);
  if (next !== undefined && next !== list) {
    adoptList(queryClient, spaceId, next);
  }
}

// Retention has removed the messages of a conversation up to `seq` (specification 3.35): nothing up to there is unread.
// Whether the person had not read some of them, as far as anybody knows: then only the server has the counters.
export function applyExpiredSeq(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  seq: number,
): boolean {
  const detailKey = conversationQueries.detail(spaceId, conversationId).queryKey;
  if (queryClient.getQueryData(detailKey) !== undefined) {
    writeKeepingStale(queryClient, detailKey, () =>
      queryClient.setQueryData(detailKey, (conversation) =>
        conversation === undefined ? conversation : expired(conversation, seq),
      ),
    );
    reloadAfterFetch(queryClient, detailKey);
  }
  const list = shownList(queryClient, spaceId);
  if (list === undefined) {
    forgetList(queryClient, spaceId);
    return spaceUnread(queryClient.getQueryData(unreadQueries.counts().queryKey), spaceId) > 0;
  }
  const next = withExpiry(list, conversationId, seq);
  if (next === undefined || next === list) {
    return false;
  }
  adoptList(queryClient, spaceId, next);
  const membership = list.items.find((entry) => entry.id === conversationId)?.membership;
  return membership != null && membership.unreadCount > 0 && membership.lastReadSeq < seq;
}

// Shows these conversations as read, or all of the Space (null) with its threads and its activity, before the server has
// confirmed it. Returns how to take it back. Only the server knows how many unread threads some of the conversations
// have, and how many of the mentions the activity counts are in them: these counters follow with the reload.
export async function showAllRead(
  queryClient: QueryClient,
  spaceId: string,
  conversationIds: readonly string[] | null,
): Promise<() => void> {
  const unreadKey = unreadQueries.counts().queryKey;
  const setThreads = (count: number) =>
    writeUnread(queryClient, unreadKey, (counts) => withSpaceThreads(counts, spaceId, count));
  const activityKey = activityQueries.unread(spaceId).queryKey;
  const inActivity = () => queryClient.getQueryData(activityKey)?.mentionCount ?? 0;
  const setInActivity = (mentionCount: number) => queryClient.setQueryData(activityKey, { mentionCount });
  // A fetch in flight would bring back the counters from before.
  await Promise.all(
    [conversationQueries.list(spaceId).queryKey, unreadKey, activityKey].map((queryKey) =>
      queryClient.cancelQueries({ queryKey, exact: true }),
    ),
  );
  const before = shownList(queryClient, spaceId);
  const threads = conversationIds === null ? spaceThreads(queryClient.getQueryData(unreadKey), spaceId) : 0;
  const mentions = conversationIds === null ? inActivity() : 0;
  const read = before === undefined ? undefined : withAllRead(before, conversationIds);
  if (read !== undefined) {
    adoptList(queryClient, spaceId, read);
  }
  if (threads > 0) {
    setThreads(0);
  }
  if (mentions > 0) {
    setInActivity(0);
  }
  return () => {
    const list = shownList(queryClient, spaceId);
    if (list !== undefined && before !== undefined && read !== undefined) {
      adoptList(queryClient, spaceId, withReadTakenBack(list, before, read));
    }
    if (threads > 0 && spaceThreads(queryClient.getQueryData(unreadKey), spaceId) === 0) {
      setThreads(threads);
    }
    if (mentions > 0 && inActivity() === 0) {
      setInActivity(mentions);
    }
  };
}

// The counters, the lists and the marks in the histories after everything was marked as read, or was not: as the server
// has them. The event reloads them too, but only where there is a connection.
export function reloadAllRead(queryClient: QueryClient, spaceId: string): void {
  void queryClient.invalidateQueries({ queryKey: conversationQueries.list(spaceId).queryKey, exact: true });
  // The counter as well, although it shows nothing by now: what came since counts.
  reloadActivitySoon(queryClient, spaceId, { mentions: true });
  void queryClient.invalidateQueries({ queryKey: threadQueries.list(spaceId).queryKey, exact: true });
  reloadUnread(queryClient);
  for (const { queryKey } of queryClient.getQueryCache().findAll({ queryKey: threadKeys.inConversations(spaceId) })) {
    reloadShownOrDrop(queryClient, queryKey);
  }
}

// Who belongs to a conversation has changed: from the response to one of the person's own actions or to a single fetch.
function changeList(
  queryClient: QueryClient,
  spaceId: string,
  change: (list: ConversationList | undefined) => ConversationList | undefined,
): void {
  const list = shownList(queryClient, spaceId);
  if (list === undefined) {
    forgetList(queryClient, spaceId);
    reloadUnread(queryClient);
    return;
  }
  const next = change(list);
  if (next === undefined || next === list) {
    return;
  }
  const listKey = conversationQueries.list(spaceId).queryKey;
  // A fetch of the list already in flight may not know about the change: its response would report as gone what just
  // joined, or bring back what just left. It is discarded and made again.
  const fetching = queryClient.isFetching({ queryKey: listKey, exact: true }) > 0;
  if (fetching) {
    void queryClient.cancelQueries({ queryKey: listKey, exact: true });
  }
  adoptList(queryClient, spaceId, next);
  if (fetching) {
    void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
  }
}

// Reloads a conversation and writes it into the person's own list. If it no longer exists for the member, it disappears
// there; null then means: gone.
export async function reloadConversation(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
): Promise<Conversation | null> {
  const detail = conversationQueries.detail(spaceId, conversationId);
  const listKey = conversationQueries.list(spaceId).queryKey;
  // A fetch that started before the change may not know about it.
  await queryClient.cancelQueries({ queryKey: detail.queryKey, exact: true });
  const before = cacheStamp(queryClient, listKey);
  const fetchedBefore = cacheStamp(queryClient, detail.queryKey);
  // If the list learned something while the response was in flight, that may be the newer state: then the response does
  // not overwrite it, and the list reloads itself.
  const settle = (change: (list: ConversationList | undefined) => ConversationList | undefined) => {
    if (cacheStamp(queryClient, listKey) === before) {
      changeList(queryClient, spaceId, change);
    } else if (shownList(queryClient, spaceId) === undefined) {
      // The list has been discarded in the meantime: then only the server knows what the response changes in the
      // counters (as in changeList).
      forgetList(queryClient, spaceId);
      reloadUnread(queryClient);
    } else {
      // The fetch of the list brings the new state; if a conversation there becomes muted or unmuted, the counters
      // reload along with it (watchMuting).
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
    }
  };
  try {
    const conversation = await queryClient.fetchQuery({ ...detail, staleTime: 0 });
    if (cacheStamp(queryClient, detail.queryKey) === fetchedBefore) {
      // A later call has superseded this one: the cancelled fetch returns what was in the cache before. That later call
      // writes the result.
      return null;
    }
    settle((list) => withConversation(list, conversation));
    return conversation;
  } catch (error) {
    if (isCancelledError(error)) {
      // A later call has superseded this one and writes the result.
      return null;
    }
    if (hasErrorCode(error, "not_found")) {
      settle((list) => withoutConversation(list, conversationId));
      forgetWhatHungOn(queryClient, spaceId);
      return null;
    }
    void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
    if (!showsList(queryClient, spaceId)) {
      // If nobody shows the list, it does not load, and watchMuting sees no change: the client therefore asks for the
      // counters itself.
      reloadUnread(queryClient);
    }
    throw error;
  } finally {
    void queryClient.invalidateQueries({ queryKey: conversationQueries.members(spaceId, conversationId).queryKey });
    void queryClient.invalidateQueries({ queryKey: memberKeys.outside(spaceId, conversationId) });
    void queryClient.invalidateQueries({ queryKey: memberKeys.inside(spaceId, conversationId) });
  }
}

// The response to one of the person's own actions is the conversation's new state: individually, in the person's own
// list and, reloaded in the background, under "Browse channels".
export function adoptConversation(queryClient: QueryClient, spaceId: string, conversation: Conversation): void {
  // The list first: whoever is watching should never see a single fetch that knows more than the list.
  changeList(queryClient, spaceId, (list) => withConversation(list, conversation));
  const detailKey = conversationQueries.detail(spaceId, conversation.id).queryKey;
  // A single fetch still in flight started before the action and would bring back the previous state.
  const fetching = queryClient.isFetching({ queryKey: detailKey, exact: true }) > 0;
  if (fetching) {
    void queryClient.cancelQueries({ queryKey: detailKey, exact: true });
  }
  queryClient.setQueryData(detailKey, conversation);
  if (fetching) {
    // What it would have brought besides (a concurrent `conversation.changed`) is fetched by a new fetch that knows the
    // action. If that fails, the list reloads (reloadConversation).
    reloadConversation(queryClient, spaceId, conversation.id).catch(() => {});
  }
  void queryClient.invalidateQueries({ queryKey: conversationKeys.channels(spaceId) });
}

// A conversation's threads and what the activity lists of it go with it: otherwise the counters and views of both would
// keep them until something else happens to reload them.
function forgetWhatHungOn(queryClient: QueryClient, spaceId: string): void {
  reloadActivitySoon(queryClient, spaceId, { mentions: mentionsMayBeGone(queryClient, spaceId) });
  void queryClient.invalidateQueries({ queryKey: threadQueries.list(spaceId).queryKey, exact: true });
  reloadUnread(queryClient);
}

// The person has left or deleted the conversation. What is loaded of it is no longer valid; nothing reloads, because
// whoever is still looking would get "not found".
export function dropConversation(queryClient: QueryClient, spaceId: string, conversationId: string): void {
  changeList(queryClient, spaceId, (list) => withoutConversation(list, conversationId));
  forgetWhatHungOn(queryClient, spaceId);
  queryClient.removeQueries({ queryKey: conversationQueries.detail(spaceId, conversationId).queryKey, exact: true });
  // Whoever leaves follows nothing there any more: the threads followed there are dropped, or left stale for as long
  // as the history still shows them.
  queryClient.removeQueries({
    queryKey: threadQueries.inConversation(spaceId, conversationId).queryKey,
    exact: true,
    type: "inactive",
  });
  const stale = [
    messageQueries.history(spaceId, conversationId).queryKey,
    conversationQueries.members(spaceId, conversationId).queryKey,
    threadQueries.inConversation(spaceId, conversationId).queryKey,
  ];
  for (const queryKey of stale) {
    void queryClient.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
  }
  void queryClient.invalidateQueries({ queryKey: conversationKeys.channels(spaceId) });
}

// The Space a query belongs to: `$api` puts the parameters of the path into the key, and every route that shows the
// Space's members has it there.
export function spaceOfKey(queryKey: QueryKey): string | null {
  const init: unknown = queryKey[2];
  const params = typeof init === "object" && init !== null && "params" in init ? init.params : null;
  const path = typeof params === "object" && params !== null && "path" in params ? params.path : null;
  return typeof path === "object" && path !== null && "spaceId" in path && typeof path.spaceId === "string"
    ? path.spaceId
    : null;
}

function queriesOf(queryClient: QueryClient, spaceId: string): Query[] {
  return queryClient.getQueryCache().findAll({ predicate: (query) => spaceOfKey(query.queryKey) === spaceId });
}

// Whether the cache shows the member anywhere in the Space: in a history or thread, among who reacted, in a list of
// members or as a participant of a direct message.
export function cachesMember(queryClient: QueryClient, spaceId: string, memberId: string): boolean {
  return queriesOf(queryClient, spaceId).some((query) => showsMember(query.state.data, memberId));
}

// A member of the Space has a new name, picture or status. A fetch in flight may bring the old ones, also one that shows the
// member for the first time (a history loading for the first time, an older page): its query counts as stale
// afterwards, and a page of a history fetched by hand sees from the cache's state that it may be older.
export function markFetchesStale(queryClient: QueryClient, spaceId: string): void {
  for (const query of queriesOf(queryClient, spaceId)) {
    if (isHistoryKey(query.queryKey)) {
      noteChange(queryClient, query.queryKey);
    }
    reloadAfterFetch(queryClient, query.queryKey);
  }
}

// The member's name, picture and status as they are now, wherever the cache shows them in the Space. No list reloads for it: a
// list loaded later brings them anyway. Only what is being fetched right now reloads afterwards.
export function applyMember(queryClient: QueryClient, spaceId: string, member: MemberLook): void {
  for (const query of queriesOf(queryClient, spaceId)) {
    const shown = query.state.data;
    const next = withMember(shown, member);
    if (next !== shown) {
      writeKeepingStale(queryClient, query.queryKey, () => queryClient.setQueryData(query.queryKey, next));
    }
  }
  markFetchesStale(queryClient, spaceId);
}

// Loads a member the cache shows anew and replaces their name, picture and status there.
export async function reloadMember(queryClient: QueryClient, spaceId: string, memberId: string): Promise<void> {
  const member = memberQueries.one(spaceId, memberId);
  // A fetch that started before the change may not know about it.
  await queryClient.cancelQueries({ queryKey: member.queryKey, exact: true });
  const fetchedBefore = cacheStamp(queryClient, member.queryKey);
  let fetched: MemberLook;
  try {
    fetched = await queryClient.fetchQuery({ ...member, staleTime: 0 });
  } catch (error) {
    // Superseded by a later call, which writes the result. Or failed: what is shown gets the new name the next time it
    // loads, and so does what is being fetched right now.
    if (!isCancelledError(error)) {
      markFetchesStale(queryClient, spaceId);
    }
    // Not found: the person no longer sees the member (a guest who shared a channel with somebody who went). What
    // shows the member reloads, so that it shows them as the server does now, without the picture it may not load.
    if (hasErrorCode(error, "not_found")) {
      for (const query of queriesOf(queryClient, spaceId)) {
        if (showsMember(query.state.data, memberId)) {
          void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true });
        }
      }
    }
    return;
  }
  if (cacheStamp(queryClient, member.queryKey) === fetchedBefore) {
    // A later call has superseded this one: the cancelled fetch returns what was in the cache before. That later call
    // writes the result.
    return;
  }
  applyMember(queryClient, spaceId, fetched);
}
