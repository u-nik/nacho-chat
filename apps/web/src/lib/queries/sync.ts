import { isCancelledError, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { hasErrorCode } from "@/lib/api/errors";
import {
  unreadTotal,
  withConversation,
  withMessageSeq,
  withoutConversation,
  withReadState,
  withSpaceUnread,
} from "@/lib/conversations";
import { placeMessage } from "@/lib/messages";
import { settled } from "@/lib/outbox";
import type { Conversation, ConversationList, Message } from "@/types";
import { conversationKeys, conversationQueries } from "./conversations";
import { messageQueries } from "./messages";
import { spaceQueries } from "./spaces";
import { unreadQueries } from "./unread";

// Die eine Stelle, die Nachrichten, Lesestände und Konversationen in den Cache einträgt: für die Antworten eigener Aufrufe und für Events (src/lib/realtime). Beide treffen in beliebiger Reihenfolge ein und laufen deshalb durch denselben Code.

// Ein Abruf, der schon unterwegs ist, überschreibt, was eben eingetragen wurde, mit einem älteren Stand: Nach ihm wird einmal neu geladen.
function reloadAfterFetch(queryClient: QueryClient, queryKey: QueryKey): void {
  if (queryClient.isFetching({ queryKey, exact: true }) === 0) {
    return;
  }
  void queryClient
    .refetchQueries({ queryKey, exact: true }, { cancelRefetch: false })
    .then(() => queryClient.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false }));
}

function ownMemberId(queryClient: QueryClient, spaceId: string): string | null {
  const spaces = queryClient.getQueryData(spaceQueries.list().queryKey);
  return spaces?.items.find((space) => space.id === spaceId)?.membership.memberId ?? null;
}

// Der Zähler eines Space ist die Summe über seine Konversationen; steht ihre Liste im Cache, folgt er ihr.
function adoptList(queryClient: QueryClient, spaceId: string, list: ConversationList): void {
  const listKey = conversationQueries.list(spaceId).queryKey;
  queryClient.setQueryData(listKey, list);
  reloadAfterFetch(queryClient, listKey);
  const unreadKey = unreadQueries.counts().queryKey;
  queryClient.setQueryData(unreadKey, (counts) => withSpaceUnread(counts, spaceId, unreadTotal(list.items)));
  reloadAfterFetch(queryClient, unreadKey);
}

// Ohne die Liste des Space lässt sich sein Zähler nur fortschreiben oder neu holen.
function bumpSpaceUnread(queryClient: QueryClient, spaceId: string): void {
  const unreadKey = unreadQueries.counts().queryKey;
  queryClient.setQueryData(unreadKey, (counts) => {
    const current = counts?.spaces.find((entry) => entry.spaceId === spaceId)?.unreadCount ?? 0;
    return withSpaceUnread(counts, spaceId, current + 1);
  });
  reloadAfterFetch(queryClient, unreadKey);
}

// Eine neue (`created`), bearbeitete oder gelöschte Nachricht. Schließt sie nicht lückenlos an den geladenen Ausschnitt an, lädt er neu.
export function applyMessage(queryClient: QueryClient, spaceId: string, message: Message, created: boolean): void {
  const own = message.author.id === ownMemberId(queryClient, spaceId);
  const conversationId = message.conversationId;
  const listKey = conversationQueries.list(spaceId).queryKey;
  const list = queryClient.getQueryData(listKey);
  const knownLastSeq = list?.items.find((entry) => entry.id === conversationId)?.lastSeq ?? null;

  const historyKey = messageQueries.history(spaceId, conversationId).queryKey;
  const history = queryClient.getQueryData(historyKey);
  const placement = placeMessage(history, message, knownLastSeq);
  if (placement.history !== undefined && placement.history !== history) {
    queryClient.setQueryData(historyKey, placement.history);
    if (!created) {
      // Eine neue Nachricht holt das Blättern nach, weil `lastSeq` sie kennt; eine Bearbeitung ginge still verloren.
      reloadAfterFetch(queryClient, historyKey);
    }
  }
  if (placement.reload) {
    void queryClient.invalidateQueries({ queryKey: historyKey, exact: true });
  }

  if (own) {
    const outboxKey = messageQueries.outbox(spaceId, conversationId).queryKey;
    if (queryClient.getQueryData(outboxKey) !== undefined) {
      queryClient.setQueryData(outboxKey, (outbox) =>
        outbox === undefined ? outbox : settled(outbox, message.clientId),
      );
    }
  }

  if (!created) {
    return;
  }
  if (list === undefined) {
    if (!own) {
      bumpSpaceUnread(queryClient, spaceId);
    }
    return;
  }
  const next = withMessageSeq(list, conversationId, message.seq, own);
  if (next !== undefined && next !== list) {
    adoptList(queryClient, spaceId, next);
  }
}

// Der Lesestand einer Konversation, vom eigenen Aufruf oder von einem anderen Gerät.
export function applyReadState(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  lastReadSeq: number,
): void {
  const list = queryClient.getQueryData(conversationQueries.list(spaceId).queryKey);
  if (list === undefined) {
    void queryClient.invalidateQueries({ queryKey: unreadQueries.counts().queryKey });
    return;
  }
  const next = withReadState(list, conversationId, lastReadSeq);
  if (next !== undefined && next !== list) {
    adoptList(queryClient, spaceId, next);
  }
}

function changeList(
  queryClient: QueryClient,
  spaceId: string,
  change: (list: ConversationList | undefined) => ConversationList | undefined,
): void {
  const list = queryClient.getQueryData(conversationQueries.list(spaceId).queryKey);
  const next = change(list);
  if (next !== undefined && next !== list) {
    adoptList(queryClient, spaceId, next);
  }
}

// Lädt eine Konversation neu und trägt sie in die eigene Liste ein. Gibt es sie für das Mitglied nicht mehr, verschwindet sie dort; null heißt dann: weg.
export async function reloadConversation(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
): Promise<Conversation | null> {
  const detail = conversationQueries.detail(spaceId, conversationId);
  // Ein Abruf, der vor der Änderung begann, kennt sie womöglich nicht.
  await queryClient.cancelQueries({ queryKey: detail.queryKey, exact: true });
  try {
    const conversation = await queryClient.fetchQuery({ ...detail, staleTime: 0 });
    changeList(queryClient, spaceId, (list) => withConversation(list, conversation));
    return conversation;
  } catch (error) {
    if (isCancelledError(error)) {
      // Ein späterer Aufruf hat diesen abgelöst und trägt das Ergebnis ein.
      return null;
    }
    if (hasErrorCode(error, "not_found")) {
      changeList(queryClient, spaceId, (list) => withoutConversation(list, conversationId));
      return null;
    }
    void queryClient.invalidateQueries({ queryKey: conversationQueries.list(spaceId).queryKey, exact: true });
    throw error;
  } finally {
    void queryClient.invalidateQueries({ queryKey: conversationQueries.members(spaceId, conversationId).queryKey });
  }
}

// Die Antwort einer eigenen Aktion ist der neue Stand der Konversation: einzeln, in der eigenen Liste und, im Hintergrund nachgeladen, unter „Channels durchstöbern“.
export function adoptConversation(queryClient: QueryClient, spaceId: string, conversation: Conversation): void {
  queryClient.setQueryData(conversationQueries.detail(spaceId, conversation.id).queryKey, conversation);
  changeList(queryClient, spaceId, (list) => withConversation(list, conversation));
  void queryClient.invalidateQueries({ queryKey: conversationKeys.channels(spaceId) });
}

// Die Person hat die Konversation verlassen oder gelöscht. Was von ihr geladen ist, gilt nicht mehr; nachgeladen wird nichts, denn wer noch hinsieht, bekäme „nicht gefunden“.
export function dropConversation(queryClient: QueryClient, spaceId: string, conversationId: string): void {
  changeList(queryClient, spaceId, (list) => withoutConversation(list, conversationId));
  queryClient.removeQueries({ queryKey: conversationQueries.detail(spaceId, conversationId).queryKey, exact: true });
  const stale = [
    messageQueries.history(spaceId, conversationId).queryKey,
    conversationQueries.members(spaceId, conversationId).queryKey,
  ];
  for (const queryKey of stale) {
    void queryClient.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
  }
  void queryClient.invalidateQueries({ queryKey: conversationKeys.channels(spaceId) });
}
