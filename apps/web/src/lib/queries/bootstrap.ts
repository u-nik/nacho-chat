import { type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import { shownSpace } from "@/lib/spaces";
import type { Account, ConversationList, SpaceList } from "@/types";
import { accountQueries } from "./account";
import { catchUpActivity } from "./activity";
import { cacheStamp, reloadAfterFetch, reloadShownOrDrop } from "./changes";
import { conversationFileKeys } from "./conversation-files";
import { conversationLinkKeys } from "./conversation-links";
import { conversationQueries, fetchConversations } from "./conversations";
import { directKeys } from "./directs";
import { draftKeys } from "./drafts";
import { messageKeys } from "./messages";
import { fetchSpaces, spaceQueries } from "./spaces";
import { threadKeys } from "./threads";
import { unreadQueries } from "./unread";

export const bootstrapQueries = {
  // The single call on startup. Its parts go into the cache of their own routes; the response itself is not kept.
  start: (spaceId: string | null) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/bootstrap", spaceId === null ? {} : { params: { query: { spaceId } } }),
      staleTime: 0,
      gcTime: 0,
    }),
};

// A part with `nextCursor` continues reading on its own route. If that fails, the cache stays empty: the area that
// needs the list then loads it itself and shows the error there.
async function seedSpaces(queryClient: QueryClient, firstPage: SpaceList): Promise<void> {
  try {
    queryClient.setQueryData(spaceQueries.list().queryKey, await fetchSpaces(undefined, firstPage));
  } catch {
    return;
  }
}

async function seedConversations(
  queryClient: QueryClient,
  spaceId: string,
  firstPage: ConversationList,
): Promise<void> {
  try {
    const list = await fetchConversations(spaceId, undefined, firstPage);
    queryClient.setQueryData(conversationQueries.list(spaceId).queryKey, list);
  } catch {
    return;
  }
}

// Loads what the UI needs first and fills the cache under the keys the components use. `spaceId` is the Space the
// address shows, as far as the device knows it; a wrong hint costs only the `conversations` part.
export async function loadStart(queryClient: QueryClient, spaceId: string | null): Promise<Account> {
  const known = queryClient.getQueryData(accountQueries.current().queryKey);
  if (known !== undefined) {
    return known;
  }
  const start = await queryClient.fetchQuery(bootstrapQueries.start(spaceId));
  queryClient.setQueryData(accountQueries.current().queryKey, start.account);
  queryClient.setQueryData(unreadQueries.counts().queryKey, start.unread);
  await Promise.all([
    seedSpaces(queryClient, start.spaces),
    spaceId !== null && start.conversations !== undefined
      ? seedConversations(queryClient, spaceId, start.conversations)
      : undefined,
  ]);
  return start.account;
}

// Whether the cache has heard anything under the key since the given time: an event or a fetch of its own.
function changedSince(queryClient: QueryClient, queryKey: QueryKey, since: number): boolean {
  return (queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0) >= since;
}

function reload(queryClient: QueryClient, queryKey: QueryKey): void {
  void queryClient.invalidateQueries({ queryKey, exact: true });
}

// What startup brought is already somewhat old by the first hello of the realtime connection, and nobody heard what
// happened in between. The same call fetches the account (a pause of the notifications), Spaces, counters and the
// conversations of the shown Space once more; a part that knows something newer by then reloads itself rather than being
// overwritten. `slug` is the short name in the
// address; null if it shows no Space.
export async function reloadStart(queryClient: QueryClient, slug: string | null): Promise<void> {
  // Without an account, startup is still in progress: it answers after the hello and needs no catching up.
  const accountKey = accountQueries.current().queryKey;
  if (queryClient.getQueryData(accountKey) === undefined) {
    return;
  }
  const spacesKey = spaceQueries.list().queryKey;
  const unreadKey = unreadQueries.counts().queryKey;
  const spaces = queryClient.getQueryData(spacesKey)?.items ?? [];
  const shown = shownSpace(spaces, slug);
  for (const space of spaces) {
    if (space.id !== shown?.id) {
      // Nobody listens to the list of a Space that nobody is showing: it is dropped and loads fresh when the Space
      // appears again.
      const otherKey = conversationQueries.list(space.id).queryKey;
      queryClient.removeQueries({ queryKey: otherKey, exact: true, type: "inactive" });
      reload(queryClient, otherKey);
    }
  }
  // Startup does not bring histories, nor the links and files of a conversation, nor what was said last in the direct
  // messages: what is visible reloads, the rest is dropped. Otherwise a message that was edited or deleted in the gap
  // would still show as before.
  for (const queryKey of [
    messageKeys.histories(),
    conversationLinkKeys.all(),
    conversationFileKeys.all(),
    directKeys.lists(),
  ]) {
    queryClient.removeQueries({ queryKey, type: "inactive" });
    for (const query of queryClient.getQueryCache().findAll({ queryKey })) {
      // A first fetch that is still in flight went out before the hello.
      reloadAfterFetch(queryClient, query.queryKey);
    }
    void queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
  }
  // Likewise the followed threads per conversation, from which a history marks unread replies: a reply in the gap
  // would otherwise stay unmarked.
  for (const query of queryClient.getQueryCache().findAll({ queryKey: threadKeys.inConversations() })) {
    reloadShownOrDrop(queryClient, query.queryKey);
  }
  // And the person's drafts, which no startup brings either: what another device saved in the gap would be missed.
  for (const query of queryClient.getQueryCache().findAll({ queryKey: draftKeys.lists() })) {
    reloadAfterFetch(queryClient, query.queryKey);
  }
  void queryClient.invalidateQueries({ queryKey: draftKeys.lists() }, { cancelRefetch: false });
  catchUpActivity(queryClient);
  const listKey = shown === null ? null : conversationQueries.list(shown.id).queryKey;
  const sentAt = Date.now();
  // The time of the counters is that of the server's last answer: it does not tell of a message counted since.
  const unreadBefore = cacheStamp(queryClient, unreadKey);
  try {
    const start = await queryClient.fetchQuery(bootstrapQueries.start(shown?.id ?? null));
    if (changedSince(queryClient, accountKey, sentAt)) {
      reload(queryClient, accountKey);
    } else {
      queryClient.setQueryData(accountKey, start.account);
    }
    if (cacheStamp(queryClient, unreadKey) !== unreadBefore) {
      reload(queryClient, unreadKey);
    } else {
      queryClient.setQueryData(unreadKey, start.unread);
    }
    const fetched = await fetchSpaces(undefined, start.spaces);
    if (changedSince(queryClient, spacesKey, sentAt)) {
      reload(queryClient, spacesKey);
    } else {
      queryClient.setQueryData(spacesKey, fetched);
    }
    if (shown === null || listKey === null) {
      return;
    }
    if (start.conversations === undefined) {
      reload(queryClient, listKey);
      return;
    }
    const list = await fetchConversations(shown.id, undefined, start.conversations);
    if (changedSince(queryClient, listKey, sentAt)) {
      reload(queryClient, listKey);
    } else {
      queryClient.setQueryData(listKey, list);
    }
  } catch {
    // Each part reloads on its own route and shows the error there if that fails too.
    reload(queryClient, accountKey);
    reload(queryClient, unreadKey);
    reload(queryClient, spacesKey);
    if (listKey !== null) {
      reload(queryClient, listKey);
    }
  }
}
