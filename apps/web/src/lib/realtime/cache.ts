import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { SPACE_RELOAD_SPREAD_MS } from "@/constants/chat";
import { accountQueries } from "@/lib/queries/account";
import { mentionsMayBeGone, reloadActivitySoon } from "@/lib/queries/activity";
import { isRecorded } from "@/lib/queries/administration";
import { botKeys } from "@/lib/queries/bots";
import {
  fetchSettled,
  isObserved,
  reloadAfterFetch,
  reloadChanged,
  reloadLaterUnder,
  reloadShownOrDrop,
} from "@/lib/queries/changes";
import { channelGroupKeys } from "@/lib/queries/channel-groups";
import { commandQueries } from "@/lib/queries/commands";
import { conversationFileKeys } from "@/lib/queries/conversation-files";
import { conversationLinkKeys } from "@/lib/queries/conversation-links";
import { conversationKeys, conversationQueries, referencesTo } from "@/lib/queries/conversations";
import { customCommandQueries } from "@/lib/queries/custom-commands";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { directKeys, directsChanged } from "@/lib/queries/directs";
import { domainQueries } from "@/lib/queries/domains";
import { draftsChanged } from "@/lib/queries/draft-store";
import { reloadDrafts } from "@/lib/queries/drafts";
import { emojiKeys } from "@/lib/queries/emoji";
import { groupKeys, groupQueries } from "@/lib/queries/groups";
import { highlightKeys } from "@/lib/queries/highlight";
import { invitationQueries } from "@/lib/queries/invitations";
import { keywordKeys } from "@/lib/queries/keywords";
import { memberKeys, memberQueries } from "@/lib/queries/members";
import { messageKeys, messageQueries } from "@/lib/queries/messages";
import { applyExpiry } from "@/lib/queries/retention";
import { roleQueries } from "@/lib/queries/roles";
import { reloadSaved } from "@/lib/queries/saved";
import { scheduledKeys, scheduledQueries } from "@/lib/queries/scheduled";
import { sharedChannelKeys } from "@/lib/queries/shared-channels";
import { spaceQueries } from "@/lib/queries/spaces";
import {
  applyMessage,
  applyPinCount,
  applyReadState,
  cachesMember,
  forgetList,
  markFetchesStale,
  reloadConversation,
  reloadMember,
  reloadThreadsOf,
  reloadUnread,
  showsList,
  spaceOfKey,
} from "@/lib/queries/sync";
import { threadKeys, threadQueries } from "@/lib/queries/threads";
import { unreadQueries } from "@/lib/queries/unread";
import { workflowKeys, workflowQueries } from "@/lib/queries/workflows";
import { mayHoldNotice } from "@/lib/read-state";
import { isInUse } from "@/lib/spaces";
import type { Thread } from "@/types";
import type { RealtimeEvent } from "./events";
import { workflowsChanged } from "./workflows";

// What the browser computes itself or loads from the build does not change with an interruption.
const LOCAL: readonly unknown[] = [highlightKeys.all()[0], emojiKeys.all()[0]];

// What happened in the meantime is missing: what nobody shows right now is discarded instead of being shown stale
// later; everything visible that comes from the server reloads.
export function reloadAfterInterruption(queryClient: QueryClient): void {
  queryClient.removeQueries({ queryKey: messageKeys.histories(), type: "inactive" });
  queryClient.removeQueries({ queryKey: threadKeys.replies(), type: "inactive" });
  // A thread opens at its read state: an old state would not show the "New" line and would report unseen replies as
  // read.
  queryClient.removeQueries({ queryKey: threadKeys.details(), type: "inactive" });
  // Likewise the followed threads per conversation: old ones would mark the wrong messages as having new replies.
  // They reload on their own: a first fetch still in flight went out before the interruption and cannot be replaced.
  const followed = queryClient.getQueryCache().findAll({ queryKey: threadKeys.inConversations() });
  for (const query of followed) {
    reloadShownOrDrop(queryClient, query.queryKey, { replace: true });
  }
  queryClient.removeQueries({ queryKey: conversationKeys.lists(), type: "inactive" });
  // The list of the direct messages would show for a moment what was said last before the interruption.
  queryClient.removeQueries({ queryKey: directKeys.lists(), type: "inactive" });
  void queryClient.invalidateQueries({
    // Nor does a look at a Space of the administration repeat itself: it would be recorded as another one.
    predicate: (query) =>
      !LOCAL.includes(query.queryKey[0]) && !isRecorded(query.queryKey) && !followed.includes(query),
  });
  // Scheduled messages reload even where nobody shows them, as with their event: a failure in the meantime is told on
  // every device (tellScheduledFailures).
  void queryClient.invalidateQueries({ queryKey: scheduledKeys.lists(), refetchType: "all" });
}

// Whether the Space is in the person's list. In one they no longer belong to or are deactivated in, there is nothing to
// reload for them.
function isMemberOf(queryClient: QueryClient, spaceId: string): boolean {
  const spaces = queryClient.getQueryData(spaceQueries.list().queryKey);
  return spaces?.items.some((space) => space.id === spaceId) ?? false;
}

// Whether the person has a conversation in their list or is looking at it right now.
function isConcerned(queryClient: QueryClient, spaceId: string, conversationId: string): boolean {
  const list = queryClient.getQueryData(conversationQueries.list(spaceId).queryKey);
  const viewed = queryClient.getQueryState(conversationQueries.detail(spaceId, conversationId).queryKey) !== undefined;
  return viewed || (list?.items.some((entry) => entry.id === conversationId) ?? false);
}

// Reloads a conversation that has changed, for whoever it concerns. A list that is loading right now may bring the
// conversation as it was before the change: whether it does shows only once the list is there.
function reloadIfConcerned(queryClient: QueryClient, spaceId: string, conversationId: string): void {
  const reload = () => {
    // If the fetch fails, the list reloads (reloadConversation); there is nothing more to do here.
    reloadConversation(queryClient, spaceId, conversationId).catch(() => {});
  };
  if (isConcerned(queryClient, spaceId, conversationId)) {
    reload();
    return;
  }
  void fetchSettled(queryClient, conversationQueries.list(spaceId).queryKey).then(() => {
    if (isMemberOf(queryClient, spaceId) && isConcerned(queryClient, spaceId, conversationId)) {
      reload();
    }
  });
}

// A conversation is new, changed or deleted. Only whoever has it in their list or is looking at it right now is
// affected.
function conversationChanged(queryClient: QueryClient, spaceId: string, conversationId: string): void {
  if (!isMemberOf(queryClient, spaceId)) {
    return;
  }
  // Every public channel is listed under "Browse channels", including one the person does not belong to.
  void queryClient.invalidateQueries({ queryKey: conversationKeys.channels(spaceId) });
  // A message's reference to it shows its name, or that the person cannot see it.
  void queryClient.invalidateQueries(referencesTo(spaceId, conversationId));
  // Sharing it with another Space begins or ends with this event (3.27): what the administration shows of it reloads.
  void queryClient.invalidateQueries({ queryKey: sharedChannelKeys.listOf(spaceId) });
  void queryClient.invalidateQueries({ queryKey: sharedChannelKeys.invitationsOf(spaceId) });
  void queryClient.invalidateQueries({ queryKey: sharedChannelKeys.channelInvitationsOf(spaceId) });
  // Whether a workflow switched on there can start depends on the channel (archived) and who belongs to it (its bot):
  // `workflows.changed` does not say that (specification 5.8).
  workflowsChanged(queryClient, workflowQueries.inChannel(spaceId, conversationId).queryKey, (reload) =>
    spreadIn(queryClient, spaceId, reload),
  );
  reloadIfConcerned(queryClient, spaceId, conversationId);
  if (!isConcerned(queryClient, spaceId, conversationId) && !showsList(queryClient, spaceId)) {
    // Without the Space's list, nobody knows whether the conversation was one of the person's own: if it was deleted,
    // its unread messages drop out of the Space's counter, and its entries out of the activity. A public channel changes
    // for the whole Space at the same moment; the requests are therefore spread out.
    spread(() => {
      reloadUnread(queryClient);
      reloadActivitySoon(queryClient, spaceId, { mentions: mentionsMayBeGone(queryClient, spaceId) });
    });
  }
}

// Somebody joined or left a call, or it started or ended (3.29). All members of the conversation hear it at the same
// moment: the reloads are spread out. Whoever is in the call learns the rest from the media server.
function callChanged(queryClient: QueryClient, spaceId: string, conversationId: string): void {
  spreadIn(queryClient, spaceId, () => reloadIfConcerned(queryClient, spaceId, conversationId));
}

// What every browser of a Space hears at the same moment, each one answers after its own random delay: otherwise all
// would ask at once.
function spread(reload: () => void): void {
  setTimeout(reload, Math.random() * SPACE_RELOAD_SPREAD_MS);
}

// The same for what belongs to a Space. By the time the delay is over, the person may have lost the Space themselves:
// asking for something in it would only bring an error. If their list of Spaces is loading right now, the new one counts.
function spreadIn(queryClient: QueryClient, spaceId: string, reload: () => void): void {
  spread(() => {
    void (async () => {
      await fetchSettled(queryClient, spaceQueries.list().queryKey);
      if (isMemberOf(queryClient, spaceId)) {
        reload();
      }
    })();
  });
}

// The person belongs to different conversations than before. The event arrives as soon as the connection follows the
// new ones; a history that loaded before (a channel the person was just added to) may have missed an edit.
function conversationsChanged(queryClient: QueryClient, spaceId: string): void {
  const listKey = conversationQueries.list(spaceId).queryKey;
  const list = { queryKey: listKey, exact: true };
  // Leaving a channel takes it out of its group, without an event of its own (specification 3.24).
  void queryClient.invalidateQueries({ queryKey: channelGroupKeys.list(spaceId), exact: true });
  // Likewise the drafts there go with the membership (3.7).
  reloadDrafts(queryClient, spaceId);
  // A new direct message brings what was said in it before the connection followed it.
  directsChanged(queryClient, spaceId);
  void queryClient.invalidateQueries({ queryKey: unreadQueries.counts().queryKey });
  // The activity shows what the person can read: with a channel its entries go, or its reactions come back.
  reloadActivitySoon(queryClient, spaceId, { mentions: true });
  // A thread counts only while one belongs to its conversation.
  void queryClient.invalidateQueries({ queryKey: threadQueries.list(spaceId).queryKey, exact: true });
  // Whoever left a conversation follows nothing there any more, also if they are back in it by now: the followed
  // threads per conversation that nobody shows are dropped. Those in view count as stale and load only with the new
  // list, like the histories: asking for those of a conversation the person just left would only bring an error.
  queryClient.removeQueries({ queryKey: threadKeys.inConversations(spaceId), type: "inactive" });
  void queryClient.invalidateQueries({ queryKey: threadKeys.inConversations(spaceId), refetchType: "none" });
  // Links and files are told only to those who are in the conversation: what changed while the person was not in it is
  // missing.
  void queryClient.invalidateQueries({ queryKey: conversationLinkKeys.ofSpace(spaceId), refetchType: "none" });
  void queryClient.invalidateQueries({ queryKey: conversationFileKeys.ofSpace(spaceId), refetchType: "none" });
  // Which channels the person belongs to also shows under "Browse channels".
  void queryClient.invalidateQueries({ queryKey: conversationKeys.channels(spaceId) });
  // The Space's histories count as stale and load the next time they are shown. What is visible right now loads only
  // with the new list: asking for a history the person just left would only bring an error.
  const histories = { queryKey: messageKeys.historiesOf(spaceId) };
  for (const query of queryClient.getQueryCache().findAll(histories)) {
    if (!query.isActive()) {
      // A loader is fetching the history right now, and nobody shows it yet: the end of the fetch would remove the mark
      // again.
      reloadAfterFetch(queryClient, query.queryKey);
    }
  }
  void queryClient.invalidateQueries({ ...histories, refetchType: "none" });
  if (!isObserved(queryClient, listKey)) {
    // Nobody shows the list: it is dropped and loads fresh when the Space appears again. Otherwise a loader would read
    // from it a conversation the person no longer belongs to.
    forgetList(queryClient, spaceId);
    return;
  }
  void (async () => {
    await queryClient.invalidateQueries(list);
    // A second event or one of the person's own actions may supersede the fetch; then the one that follows it counts.
    await fetchSettled(queryClient, listKey);
    const state = queryClient.getQueryState(listKey);
    if (state === undefined || state.status !== "success" || state.isInvalidated) {
      return;
    }
    for (const entry of queryClient.getQueryData(listKey)?.items ?? []) {
      // Even a fetch that is already running may have started before the connection followed: it is superseded.
      const history = { queryKey: messageQueries.history(spaceId, entry.id).queryKey, exact: true };
      void queryClient.refetchQueries({ ...history, type: "active" });
      // Likewise its links and files.
      void queryClient.refetchQueries({ queryKey: conversationLinkKeys.list(spaceId, entry.id), type: "active" });
      void queryClient.refetchQueries({ queryKey: conversationFileKeys.of(spaceId, entry.id), type: "active" });
      // The followed threads likewise; those whose history has closed since the event go.
      reloadShownOrDrop(queryClient, threadQueries.inConversation(spaceId, entry.id).queryKey);
    }
  })();
}

// With a Space's members, what its conversations show changes: direct messages are named after their participants and
// show their status, channels count their members, and there is no event per channel for joining the default channels.
// The list reloads spread out.
function membersChanged(queryClient: QueryClient, spaceId: string): void {
  void queryClient.invalidateQueries({ queryKey: memberQueries.list(spaceId).queryKey });
  // The roles say how many people have each.
  void queryClient.invalidateQueries({ queryKey: roleQueries.list(spaceId).queryKey, exact: true });
  // A bot is a member: whoever has the bots of the Space open sees one come, go or change. A workflow whose bot was
  // removed can start nowhere any more: what the channels offer reloads, where it is shown after its own delay.
  void queryClient.invalidateQueries({ queryKey: botKeys.ofSpace(spaceId) });
  void queryClient.invalidateQueries({ queryKey: workflowKeys.inChannels(spaceId), refetchType: "none" });
  spreadIn(
    queryClient,
    spaceId,
    () => void queryClient.refetchQueries({ queryKey: workflowKeys.inChannels(spaceId), type: "active" }),
  );
  // A channel's members carry names and status; whatever of them is open reloads.
  void queryClient.invalidateQueries({ queryKey: conversationKeys.memberLists() });
  const lookups = memberKeys.detailsOf(spaceId);
  // A member who was loaded, or is being loaded right now, may have left: the creator at the start of a channel then
  // goes unnamed (specification 3.16). What is shown loads again after its own delay, the rest when it is shown next.
  reloadLaterUnder(queryClient, lookups, (reload) => spreadIn(queryClient, spaceId, reload));
  // A mention whose member could not be loaded may be one the person sees now (a guest who shares a channel anew).
  void queryClient.invalidateQueries({ queryKey: lookups, predicate: (query) => query.state.status === "error" });
  // The numbers of the Space count its members and guests: the settings reload them if they are open.
  void queryClient.invalidateQueries({ queryKey: spaceQueries.detail(spaceId).queryKey, exact: true });
  // So do a group's members, and a group counts only its active ones. Every browser of the Space keeps its groups
  // loaded: they reload spread out, like the conversations.
  groupsChanged(queryClient, spaceId);
  spreadIn(queryClient, spaceId, () => {
    void queryClient.invalidateQueries({ queryKey: conversationQueries.list(spaceId).queryKey, exact: true });
    // A public channel someone is looking at without belonging to it is in no list.
    void queryClient.invalidateQueries({ queryKey: conversationKeys.details() });
  });
}

// The person's Spaces that nobody can use right now, deleted or suspended.
function closedSpaces(queryClient: QueryClient): ReadonlySet<string> {
  const spaces = queryClient.getQueryData(spaceQueries.list().queryKey)?.items ?? [];
  return new Set(spaces.filter((space) => !isInUse(space)).map((space) => space.id));
}

// What the cache holds of a Space under a key without the path of a route (spaceOfKey).
const NAMED_BY_SPACE: readonly unknown[] = [conversationLinkKeys.all()[0], conversationKeys.references("")[0]];

// Which of the Spaces that were closed can be used again. While one was closed, nothing told of what changed in it: what
// was loaded before goes, or loads again where somebody shows it already.
function reloadReopened(queryClient: QueryClient, closed: ReadonlySet<string>): void {
  for (const space of queryClient.getQueryData(spaceQueries.list().queryKey)?.items ?? []) {
    if (!closed.has(space.id) || !isInUse(space)) {
      continue;
    }
    const ofSpace = ({ queryKey }: { queryKey: QueryKey }) =>
      spaceOfKey(queryKey) === space.id || (NAMED_BY_SPACE.includes(queryKey[0]) && queryKey[1] === space.id);
    queryClient.removeQueries({
      type: "inactive",
      // A loader that is fetching it right now would lose its answer.
      predicate: (query) => ofSpace(query) && query.state.fetchStatus === "idle",
    });
    void queryClient.invalidateQueries({ predicate: ofSpace });
    // Both stay, for what is compared with them: the drafts of this device, and the messages that failed meanwhile, which
    // every device tells even where nobody shows them (reloadAfterInterruption).
    reloadDrafts(queryClient, space.id);
    void queryClient.invalidateQueries({ queryKey: scheduledQueries.list(space.id).queryKey, refetchType: "all" });
  }
}

// Name, icon and settings of a Space, its roles, its deletion or its suspension. What the person may themselves comes
// with the list of Spaces; the roles and what an open form of the Space shows (its settings, what members and guests
// may) load once the list says that the Space is still in use: another one is delivered to hardly anybody.
async function spaceChanged(queryClient: QueryClient, spaceId: string): Promise<void> {
  const closed = closedSpaces(queryClient);
  await queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey, exact: true });
  reloadReopened(queryClient, closed);
  const spaces = queryClient.getQueryData(spaceQueries.list().queryKey);
  if (spaces?.items.some((space) => space.id === spaceId && isInUse(space))) {
    void queryClient.invalidateQueries({ queryKey: roleQueries.list(spaceId).queryKey, exact: true });
    void queryClient.invalidateQueries({ queryKey: spaceQueries.detail(spaceId).queryKey, exact: true });
  }
}

// The person belongs to other Spaces than before, or their role or away state in one has changed. A guest who becomes
// a member sees everybody now, and a member who becomes a guest only some: once the list of Spaces has reloaded, the
// members of each Space the person still belongs to reload too. Asking for those of a Space they have just lost would
// only bring an error.
function membershipsChanged(queryClient: QueryClient): void {
  const closed = closedSpaces(queryClient);
  void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey, exact: true });
  void queryClient.invalidateQueries({ queryKey: unreadQueries.counts().queryKey });
  // A Space the person has just joined another way is no longer offered.
  void queryClient.invalidateQueries({ queryKey: accountQueries.joinableSpaces().queryKey, exact: true });
  void (async () => {
    await fetchSettled(queryClient, spaceQueries.list().queryKey);
    // A second event may supersede the fetch; then the one that follows it counts.
    const state = queryClient.getQueryState(spaceQueries.list().queryKey);
    if (state === undefined || state.status !== "success" || state.isInvalidated) {
      return;
    }
    reloadReopened(queryClient, closed);
    for (const space of queryClient.getQueryData(spaceQueries.list().queryKey)?.items ?? []) {
      void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(space.id) });
      void queryClient.invalidateQueries({ queryKey: conversationKeys.memberListsOf(space.id) });
      // The Space's own commands are a member's to run, not a guest's: the composer's list follows the role.
      void queryClient.invalidateQueries({ queryKey: commandQueries.list(space.id).queryKey, exact: true });
    }
  })();
}

// A member has a new name, picture or status. Every browser of the Space hears this at the same moment; one that shows the
// member anywhere loads them after its own delay and replaces what is new wherever it shows them. No list reloads for it.
function memberUpdated(queryClient: QueryClient, spaceId: string, memberId: string): void {
  spreadIn(queryClient, spaceId, () => {
    if (cachesMember(queryClient, spaceId, memberId)) {
      void reloadMember(queryClient, spaceId, memberId);
    } else {
      markFetchesStale(queryClient, spaceId);
    }
  });
}

// The open invitations of a Space, which the person may see, or what their own address lets them join, which the Space
// switcher offers: the invitations to it and the Spaces its domain opens (3.36). Only what is shown reloads; the latter
// after a random delay, because a domain that is proven or lapses tells every account under it at the same moment.
function invitationsChanged(queryClient: QueryClient, spaceId: string | undefined): void {
  if (spaceId !== undefined) {
    void queryClient.invalidateQueries({ queryKey: invitationQueries.list(spaceId).queryKey, exact: true });
    return;
  }
  spread(() => {
    void queryClient.invalidateQueries({ queryKey: accountQueries.invitations().queryKey, exact: true });
    void queryClient.invalidateQueries({ queryKey: accountQueries.joinableSpaces().queryKey, exact: true });
  });
}

// A group of the Space is new, changed or deleted, or someone joined or left it. Every browser of the Space hears it at
// the same moment: what is open reloads after its own delay, the rest when it is shown next.
function groupsChanged(queryClient: QueryClient, spaceId: string): void {
  if (!isMemberOf(queryClient, spaceId)) {
    return;
  }
  const list = { queryKey: groupQueries.list(spaceId).queryKey, exact: true };
  const members = { queryKey: groupKeys.members(spaceId) };
  void queryClient.invalidateQueries({ ...list, refetchType: "none" });
  void queryClient.invalidateQueries({ ...members, refetchType: "none" });
  // A fetch already under way read the groups before this change; its end would remove the mark that counting a new
  // message relies on (applyMessage).
  reloadAfterFetch(queryClient, list.queryKey);
  spreadIn(queryClient, spaceId, () => {
    void queryClient.refetchQueries({ ...list, type: "active" });
    void queryClient.refetchQueries({ ...members, type: "active" });
  });
}

// A command of the Space came, changed or went, or the bot it answers as did (3.10). Every browser of the Space hears it at
// the same moment: the composer's list reloads after its own delay if it is open, otherwise when it is shown next.
function commandsChanged(queryClient: QueryClient, spaceId: string): void {
  const list = { queryKey: commandQueries.list(spaceId).queryKey, exact: true };
  void queryClient.invalidateQueries({ ...list, refetchType: "none" });
  void queryClient.invalidateQueries({ queryKey: customCommandQueries.list(spaceId).queryKey, exact: true });
  spreadIn(queryClient, spaceId, () => void queryClient.refetchQueries({ ...list, type: "active" }));
}

// An emoji of the Space came or went (3.28): the picker, the list after `:` and the settings read the list. Everybody in
// the Space hears it at the same moment, guests included; the lists that are shown reload spread out.
function customEmojiChanged(queryClient: QueryClient, spaceId: string): void {
  const list = { queryKey: customEmojiQueries.list(spaceId).queryKey, exact: true };
  void queryClient.invalidateQueries({ ...list, refetchType: "none" });
  spreadIn(queryClient, spaceId, () => void queryClient.refetchQueries({ ...list, type: "active" }));
}

// The links below a conversation's header are different now (3.33). Everybody in it hears it at the same moment: links that
// are shown reload after their own delay, others when they are shown next.
function linksChanged(queryClient: QueryClient, spaceId: string, conversationId: string): void {
  const list = { queryKey: conversationLinkKeys.list(spaceId, conversationId), exact: true };
  void queryClient.invalidateQueries({ ...list, refetchType: "none" });
  // A fetch under way read the links before this change: its answer would clear the mark.
  reloadAfterFetch(queryClient, list.queryKey);
  spreadIn(queryClient, spaceId, () => void queryClient.refetchQueries({ ...list, type: "active" }));
}

// A thread is something different for the person than before: there is a new reply in one they follow, or they followed
// it, unfollowed it or read there (on another device).
function threadsChanged(queryClient: QueryClient, spaceId: string, conversationId: string, messageId: string): void {
  void queryClient.invalidateQueries({ queryKey: threadQueries.list(spaceId).queryKey, exact: true });
  // Read there on another device, a reply is read in the activity as well; a new one comes with its notification.
  reloadActivitySoon(queryClient, spaceId, { mentions: mentionsMayBeGone(queryClient, spaceId) });
  reloadThread(queryClient, threadQueries.detail(spaceId, conversationId, messageId).queryKey);
  // Everyone who follows a busy thread hears a reply in it at the same moment; each asks for the counters and for the
  // marks in the conversation's history after its own delay. Marks that nobody shows go at once: a conversation that
  // opens within the delay would show them from memory.
  const shown = isObserved(queryClient, threadQueries.inConversation(spaceId, conversationId).queryKey);
  if (!shown) {
    reloadThreadsOf(queryClient, spaceId, conversationId);
  }
  spread(() => reloadUnread(queryClient));
  if (shown) {
    spreadIn(queryClient, spaceId, () => reloadThreadsOf(queryClient, spaceId, conversationId));
  }
}

// The person marked everything as read in the Space, or in some of its conversations. The activity, and what lists
// threads and counts them, reload with `conversations.changed`, which comes along with this event (specification 5.8);
// here the threads loaded individually.
function allThreadsChanged(queryClient: QueryClient, spaceId: string): void {
  for (const query of queryClient.getQueryCache().findAll({ queryKey: threadKeys.detailsOf(spaceId) })) {
    reloadThread(queryClient, query.queryKey);
  }
}

// A thread as the person sees it reloads if it is shown; otherwise its state is dropped.
function reloadThread(queryClient: QueryClient, queryKey: QueryKey): void {
  const detail = { queryKey, exact: true };
  if (isObserved(queryClient, detail.queryKey)) {
    void queryClient.invalidateQueries(detail);
  } else if (queryClient.isFetching(detail) > 0) {
    // The thread is opening right now: its fetch started before this event.
    reloadAfterFetch(queryClient, detail.queryKey);
  } else {
    // Nobody shows the thread: its state is dropped instead of briefly counting as the current one the next time it
    // opens. From it, the "New" line would appear in the wrong place or not at all.
    queryClient.removeQueries(detail);
  }
}

// A mention or one of their keywords notified the person in a conversation. If it was a reply in a thread they do not
// follow, through a group (specification 3.21) or a keyword (3.14), the thread learns of it only by reloading
// (`noticeSeq`), and only then reports that they have read it. The event names no thread: every thread of the
// conversation the person has loaded or is loading without following it reloads; a thread they follow knows its read
// state already.
function noticeArrived(queryClient: QueryClient, spaceId: string, conversationId: string): void {
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: threadKeys.detailsIn(spaceId, conversationId) })) {
    if (mayHoldNotice(queryClient.getQueryData<Thread>(query.queryKey))) {
      reloadThread(queryClient, query.queryKey);
    }
  }
}

// One of the person's scheduled messages in the Space is new, changed, sent, failed or deleted, perhaps on another device.
// The list reloads even if nobody shows it right now: only then does this tab learn of a failure and report it
// (watchScheduledFailures). A tab in the background fetches without retries and without waiting for the network to
// count as online.
function scheduledChanged(queryClient: QueryClient, spaceId: string): void {
  if (!isMemberOf(queryClient, spaceId)) {
    return;
  }
  const list = scheduledQueries.list(spaceId);
  if (queryClient.getQueryState(list.queryKey) === undefined) {
    void queryClient.prefetchQuery({ ...list, retry: false, networkMode: "always" });
    return;
  }
  void queryClient.invalidateQueries({ queryKey: list.queryKey, exact: true, refetchType: "all" });
}

// The only place that transfers events into the query cache. `hello` carries nothing for the cache; ephemeral state
// (`typing`, `presence`) is in the stores next to it, the browser reports `notification.created` (notifier.ts), which
// reloads only the activity and the threads a mention or a keyword may concern here, and a toast reports `file.blocked`
// (blocked-file.ts); `message.updated` brings the file's new state.
export function applyEvent(queryClient: QueryClient, event: RealtimeEvent): void {
  switch (event.type) {
    case "hello":
      return;
    case "resync":
      reloadAfterInterruption(queryClient);
      return;
    case "message.created":
    case "message.updated":
      applyMessage(queryClient, event.spaceId, event.message, event.type === "message.created", event.reaction);
      if (event.pin !== undefined) {
        applyPinCount(queryClient, event.spaceId, event.conversationId, event.pin.pinCount);
      }
      return;
    case "read.updated":
      applyReadState(queryClient, event.spaceId, event.conversationId, event.lastReadSeq, event.mentionCount);
      return;
    case "messages.expired":
      if (isMemberOf(queryClient, event.spaceId)) {
        applyExpiry(queryClient, event);
      }
      return;
    case "threads.changed":
      if (event.conversationId === undefined || event.messageId === undefined) {
        allThreadsChanged(queryClient, event.spaceId);
      } else {
        threadsChanged(queryClient, event.spaceId, event.conversationId, event.messageId);
      }
      return;
    case "notification.created":
      if (event.kind === "mention" || event.kind === "keyword") {
        noticeArrived(queryClient, event.spaceId, event.conversationId);
      }
      // A reminder is none of what others did (specification 3.14).
      if (event.kind !== "reminder" && isMemberOf(queryClient, event.spaceId)) {
        reloadActivitySoon(queryClient, event.spaceId, { mentions: event.kind === "mention" });
      }
      return;
    case "typing":
    case "presence":
    case "file.blocked":
      return;
    case "conversation.changed":
      conversationChanged(queryClient, event.spaceId, event.conversationId);
      return;
    case "conversation-links.changed":
      linksChanged(queryClient, event.spaceId, event.conversationId);
      return;
    case "conversations.changed":
      conversationsChanged(queryClient, event.spaceId);
      return;
    case "members.changed":
      membersChanged(queryClient, event.spaceId);
      return;
    case "member.updated":
      memberUpdated(queryClient, event.spaceId, event.memberId);
      return;
    case "invitations.changed":
      invitationsChanged(queryClient, event.spaceId);
      return;
    case "groups.changed":
      groupsChanged(queryClient, event.spaceId);
      return;
    case "commands.changed":
      commandsChanged(queryClient, event.spaceId);
      return;
    case "emoji.changed":
      customEmojiChanged(queryClient, event.spaceId);
      return;
    case "domains.changed":
      void queryClient.invalidateQueries({ queryKey: domainQueries.list(event.spaceId).queryKey, exact: true });
      return;
    case "space.changed":
      void spaceChanged(queryClient, event.spaceId);
      return;
    case "memberships.changed":
      membershipsChanged(queryClient);
      return;
    case "quiet.changed":
      void queryClient.invalidateQueries({ queryKey: accountQueries.current().queryKey, exact: true });
      return;
    case "scheduled.changed":
      scheduledChanged(queryClient, event.spaceId);
      return;
    case "drafts.changed":
      draftsChanged(queryClient, event, event.version);
      return;
    case "saved.changed":
      if (isMemberOf(queryClient, event.spaceId)) {
        reloadSaved(queryClient, event.spaceId);
      }
      return;
    case "channel-groups.changed":
      if (isMemberOf(queryClient, event.spaceId)) {
        void queryClient.invalidateQueries({ queryKey: channelGroupKeys.list(event.spaceId), exact: true });
      }
      return;
    case "keywords.changed":
      if (isMemberOf(queryClient, event.spaceId)) {
        reloadChanged(queryClient, keywordKeys.list(event.spaceId));
      }
      return;
    case "workflows.changed":
      workflowsChanged(queryClient, workflowQueries.inChannel(event.spaceId, event.conversationId).queryKey, (reload) =>
        spreadIn(queryClient, event.spaceId, reload),
      );
      return;
    case "call.changed":
      callChanged(queryClient, event.spaceId, event.conversationId);
      return;
  }
}
