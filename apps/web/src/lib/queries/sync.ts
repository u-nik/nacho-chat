import { isCancelledError, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { hasErrorCode } from "@/lib/api/errors";
import {
  countMessage,
  unreadTotal,
  withConversation,
  withoutConversation,
  withReadState,
  withSpaceUnread,
} from "@/lib/conversations";
import { placeMessage } from "@/lib/messages";
import { settled } from "@/lib/outbox";
import type { Conversation, ConversationList, Message } from "@/types";
import { cacheStamp, isObserved, noteChange, reloadAfterFetch } from "./changes";
import { conversationKeys, conversationQueries } from "./conversations";
import { messageQueries } from "./messages";
import { ownMemberIdIn } from "./spaces";
import { unreadQueries } from "./unread";

// Die eine Stelle, die Nachrichten, Lesestände und Konversationen in den Cache einträgt: für die Antworten eigener Aufrufe und für Events (src/lib/realtime). Beide treffen in beliebiger Reihenfolge ein und laufen deshalb durch denselben Code.

// Ein Eintrag von Hand nimmt einer Abfrage die Marke „veraltet“. Stand sie für ein Neuladen, das noch aussteht (gerade zeigt sie niemand), bleibt es dabei.
function writeKeepingStale(queryClient: QueryClient, queryKey: QueryKey, write: () => void): void {
  const stale = queryClient.getQueryState(queryKey)?.isInvalidated ?? false;
  write();
  if (stale) {
    void queryClient.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false });
  }
}

// Die Liste eines Space zählt nur, solange sie jemand zeigt: Dann halten Events und Abrufe sie vollständig.
function shownList(queryClient: QueryClient, spaceId: string): ConversationList | undefined {
  const listKey = conversationQueries.list(spaceId).queryKey;
  return isObserved(queryClient, listKey) ? queryClient.getQueryData(listKey) : undefined;
}

// Eine Liste, die niemand zeigt, lädt auch niemand nach; ihr fehlt womöglich längst eine Konversation. Statt sie fortzuschreiben, fällt sie weg: Wer den Space wieder zeigt, lädt sie frisch.
export function forgetList(queryClient: QueryClient, spaceId: string): void {
  const listKey = conversationQueries.list(spaceId).queryKey;
  if ((queryClient.getQueryState(listKey)?.fetchStatus ?? "idle") !== "idle") {
    // Ein Loader holt sie gerade oder wartet dafür auf das Netz: Seine Antwort kennt die Änderung womöglich nicht. Verworfen würde sein Abruf abgebrochen.
    reloadAfterFetch(queryClient, listKey);
    return;
  }
  queryClient.removeQueries({ queryKey: listKey, exact: true, type: "inactive" });
}

// Der Zähler eines Space ist die Summe über seine Konversationen; zeigt jemand ihre Liste, folgt er ihr.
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

export function reloadUnread(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: unreadQueries.counts().queryKey, exact: true });
}

// Ob die Liste eines Space zählt: Nur dann folgt sein Zähler ihr; sonst holt ihn neu, wer von einer Änderung hört, die er nicht selbst nachrechnen kann.
export function showsList(queryClient: QueryClient, spaceId: string): boolean {
  return shownList(queryClient, spaceId) !== undefined;
}

// Eine neue (`created`), bearbeitete oder gelöschte Nachricht. Schließt sie nicht lückenlos an den geladenen Ausschnitt an, lädt er neu.
export function applyMessage(queryClient: QueryClient, spaceId: string, message: Message, created: boolean): void {
  if (message.threadRootId !== null) {
    // Eine Antwort steht in ihrem Thread, nicht im Verlauf der Konversation, und zählt dort nicht als ungelesen.
    return;
  }
  const own = message.author.id === ownMemberIdIn(queryClient, spaceId);
  const conversationId = message.conversationId;
  const listKey = conversationQueries.list(spaceId).queryKey;
  const list = shownList(queryClient, spaceId);
  const knownLastSeq = list?.items.find((entry) => entry.id === conversationId)?.lastSeq ?? null;

  const historyKey = messageQueries.history(spaceId, conversationId).queryKey;
  const history = queryClient.getQueryData(historyKey);
  const placement = placeMessage(history, message, knownLastSeq);
  // Auch eine Bearbeitung außerhalb des Ausschnitts wird eingetragen, obwohl sie ihn nicht ändert: Wer gerade eine Seite holt, sieht am Stand des Cache, dass seine Antwort die Bearbeitung womöglich nicht kennt.
  if (placement.history !== undefined && (placement.history !== history || !created)) {
    writeKeepingStale(queryClient, historyKey, () => queryClient.setQueryData(historyKey, placement.history));
    if (!created) {
      // Eine neue Nachricht holt das Blättern nach, weil `lastSeq` sie kennt; eine Bearbeitung ginge still verloren.
      reloadAfterFetch(queryClient, historyKey);
    }
  } else if (history === undefined && !created) {
    // Noch liegt kein Ausschnitt da. Wer ihn gerade holt, kennt die Bearbeitung womöglich nicht: Der Abruf über die Abfrage gilt danach als veraltet, der von Hand sieht es am Stand des Cache.
    noteChange(queryClient, historyKey);
    reloadAfterFetch(queryClient, historyKey);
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
  const counted = countMessage(list, conversationId, message.seq, own);
  switch (counted.kind) {
    case "listed":
      if (counted.list !== list) {
        adoptList(queryClient, spaceId, counted.list);
      }
      return;
    case "missing":
      // Die Nachricht einer neuen Konversation kommt vor dem Event, das sie ankündigt (`conversations.changed`).
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
      reloadUnread(queryClient);
      return;
    case "unlisted":
      forgetList(queryClient, spaceId);
      if (counted.unread > 0) {
        bumpSpaceUnread(queryClient, spaceId);
      } else if (own) {
        // Mit der eigenen Nachricht (aus einem anderen Tab) rückt der Lesestand ans Ende: Was dort ungelesen war, zählt nicht mehr, und wie viel das war, weiß nur der Server.
        reloadUnread(queryClient);
      }
      return;
  }
}

// Der Lesestand einer Konversation, vom eigenen Aufruf oder von einem anderen Gerät.
export function applyReadState(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  lastReadSeq: number,
): void {
  const list = shownList(queryClient, spaceId);
  if (list === undefined) {
    forgetList(queryClient, spaceId);
    reloadUnread(queryClient);
    return;
  }
  const next = withReadState(list, conversationId, lastReadSeq);
  if (next !== undefined && next !== list) {
    adoptList(queryClient, spaceId, next);
  }
}

// Wer einer Konversation angehört, hat sich geändert: aus der Antwort einer eigenen Aktion oder eines Einzelabrufs.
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
  // Ein Abruf der Liste, der schon unterwegs ist, kennt die Änderung womöglich nicht: Seine Antwort meldete als weg, was eben dazukam, oder brächte zurück, was eben ging. Er wird verworfen und neu gestellt.
  const fetching = queryClient.isFetching({ queryKey: listKey, exact: true }) > 0;
  if (fetching) {
    void queryClient.cancelQueries({ queryKey: listKey, exact: true });
  }
  adoptList(queryClient, spaceId, next);
  if (fetching) {
    void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
  }
}

// Lädt eine Konversation neu und trägt sie in die eigene Liste ein. Gibt es sie für das Mitglied nicht mehr, verschwindet sie dort; null heißt dann: weg.
export async function reloadConversation(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
): Promise<Conversation | null> {
  const detail = conversationQueries.detail(spaceId, conversationId);
  const listKey = conversationQueries.list(spaceId).queryKey;
  // Ein Abruf, der vor der Änderung begann, kennt sie womöglich nicht.
  await queryClient.cancelQueries({ queryKey: detail.queryKey, exact: true });
  const before = cacheStamp(queryClient, listKey);
  const fetchedBefore = cacheStamp(queryClient, detail.queryKey);
  // Hat die Liste etwas erfahren, während die Antwort unterwegs war, ist das womöglich das Neuere: Dann überschreibt die Antwort es nicht, und die Liste lädt selbst neu.
  const settle = (change: (list: ConversationList | undefined) => ConversationList | undefined) => {
    if (cacheStamp(queryClient, listKey) === before) {
      changeList(queryClient, spaceId, change);
    } else {
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
    }
  };
  try {
    const conversation = await queryClient.fetchQuery({ ...detail, staleTime: 0 });
    if (cacheStamp(queryClient, detail.queryKey) === fetchedBefore) {
      // Ein späterer Aufruf hat diesen abgelöst: Der abgebrochene Abruf liefert, was vorher im Cache lag. Das Ergebnis trägt jener ein.
      return null;
    }
    settle((list) => withConversation(list, conversation));
    return conversation;
  } catch (error) {
    if (isCancelledError(error)) {
      // Ein späterer Aufruf hat diesen abgelöst und trägt das Ergebnis ein.
      return null;
    }
    if (hasErrorCode(error, "not_found")) {
      settle((list) => withoutConversation(list, conversationId));
      return null;
    }
    void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
    throw error;
  } finally {
    void queryClient.invalidateQueries({ queryKey: conversationQueries.members(spaceId, conversationId).queryKey });
  }
}

// Die Antwort einer eigenen Aktion ist der neue Stand der Konversation: einzeln, in der eigenen Liste und, im Hintergrund nachgeladen, unter „Channels durchstöbern“.
export function adoptConversation(queryClient: QueryClient, spaceId: string, conversation: Conversation): void {
  // Erst die Liste: Wer zusieht, soll nie einen Einzelabruf vor sich haben, der mehr weiß als sie.
  changeList(queryClient, spaceId, (list) => withConversation(list, conversation));
  const detailKey = conversationQueries.detail(spaceId, conversation.id).queryKey;
  // Ein Einzelabruf, der noch unterwegs ist, begann vor der Aktion und brächte den Stand von vorher zurück.
  void queryClient.cancelQueries({ queryKey: detailKey, exact: true });
  queryClient.setQueryData(detailKey, conversation);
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
