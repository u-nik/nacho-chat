import { isCancelledError, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { UNREAD_RELOAD_PACE_MS } from "@/constants/chat";
import { hasErrorCode } from "@/lib/api/errors";
import {
  countMessage,
  isMuted,
  levelled,
  mentionTotal,
  mutedTotal,
  spaceMentions,
  spaceMuted,
  spaceUnread,
  unreadTotal,
  withConversation,
  withNotificationLevel,
  withoutConversation,
  withReadState,
  withSpaceUnread,
} from "@/lib/conversations";
import { findMessage, type History, newerMessage, placeMessage } from "@/lib/messages";
import { type OutgoingMessage, settled } from "@/lib/outbox";
import { withOwnChange } from "@/lib/reactions";
import type { Conversation, ConversationList, Message, NotificationLevel, ReactionChange, Thread } from "@/types";
import { cacheStamp, isObserved, noteChange, reloadAfterFetch } from "./changes";
import { conversationKeys, conversationQueries } from "./conversations";
import { messageQueries } from "./messages";
import { ownMemberIdIn } from "./spaces";
import { threadQueries } from "./threads";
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
  queryClient.setQueryData(unreadKey, (counts) =>
    withSpaceUnread(counts, spaceId, unreadTotal(list.items), mentionTotal(list.items), mutedTotal(list.items)),
  );
  reloadAfterFetch(queryClient, unreadKey);
}

// Ohne die Liste des Space lassen sich seine Zähler nur fortschreiben oder neu holen.
function bumpSpaceUnread(queryClient: QueryClient, spaceId: string, mentions: number): void {
  const unreadKey = unreadQueries.counts().queryKey;
  queryClient.setQueryData(unreadKey, (counts) =>
    withSpaceUnread(counts, spaceId, spaceUnread(counts, spaceId) + 1, spaceMentions(counts, spaceId) + mentions),
  );
  reloadAfterFetch(queryClient, unreadKey);
}

export function reloadUnread(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: unreadQueries.counts().queryKey, exact: true });
}

// Ob die Liste eines Space zählt: Nur dann folgt sein Zähler ihr; sonst holt ihn neu, wer von einer Änderung hört, die er nicht selbst nachrechnen kann.
export function showsList(queryClient: QueryClient, spaceId: string): boolean {
  return shownList(queryClient, spaceId) !== undefined;
}

// Trägt eine Nachricht in einen geladenen Ausschnitt ein: den Verlauf einer Konversation oder die Antworten eines Threads. Schließt sie nicht lückenlos an, lädt er neu.
function placeInto(
  queryClient: QueryClient,
  sliceKey: QueryKey,
  message: Message,
  created: boolean,
  knownLastSeq: number | null,
): void {
  const slice = queryClient.getQueryData<History>(sliceKey);
  const placement = placeMessage(slice, message, knownLastSeq);
  // Auch eine Bearbeitung außerhalb des Ausschnitts wird eingetragen, obwohl sie ihn nicht ändert: Wer gerade eine Seite holt, sieht am Stand des Cache, dass seine Antwort die Bearbeitung womöglich nicht kennt.
  if (placement.history !== undefined && (placement.history !== slice || !created)) {
    writeKeepingStale(queryClient, sliceKey, () => queryClient.setQueryData(sliceKey, placement.history));
    if (!created) {
      // Eine neue Nachricht holt das Blättern nach, weil `lastSeq` sie kennt; eine Bearbeitung ginge still verloren.
      reloadAfterFetch(queryClient, sliceKey);
    }
  } else if (slice === undefined && !created) {
    // Noch liegt kein Ausschnitt da. Wer ihn gerade holt, kennt die Bearbeitung womöglich nicht: Der Abruf über die Abfrage gilt danach als veraltet, der von Hand sieht es am Stand des Cache.
    noteChange(queryClient, sliceKey);
    reloadAfterFetch(queryClient, sliceKey);
  }
  if (placement.reload) {
    void queryClient.invalidateQueries({ queryKey: sliceKey, exact: true });
  }
}

// Die eigene Nachricht ist bestätigt: Sie wartet nicht mehr im Ausgang.
function settleOutgoing(queryClient: QueryClient, outboxKey: QueryKey, clientId: string): void {
  if (queryClient.getQueryData(outboxKey) !== undefined) {
    queryClient.setQueryData<OutgoingMessage[]>(outboxKey, (outbox) =>
      outbox === undefined ? outbox : settled(outbox, clientId),
    );
  }
}

// Eine Antwort steht in ihrem Thread, nicht im Verlauf der Konversation, und zählt dort nicht als ungelesen. Was sich am Thread damit ändert (Zahl der Antworten, Ungelesenes), bringen die Ausgangsnachricht und `threads.changed`.
function applyReply(
  queryClient: QueryClient,
  spaceId: string,
  message: Message,
  rootId: string,
  created: boolean,
  own: boolean,
): void {
  const conversationId = message.conversationId;
  placeInto(queryClient, threadQueries.replies(spaceId, conversationId, rootId).queryKey, message, created, null);
  if (own) {
    settleOutgoing(queryClient, threadQueries.outbox(spaceId, conversationId, rootId).queryKey, message.clientId);
  }
}

// Eine geänderte Nachricht ist womöglich die Ausgangsnachricht eines Threads, den jemand zeigt oder in der Ansicht „Threads“ führt.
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

// Der Thread aus der Antwort einer eigenen Aktion (folgen, lesen). Was aus ihm folgt, lädt neu: die Ansicht „Threads“ und der Zähler des Space.
export function adoptThread(queryClient: QueryClient, spaceId: string, thread: Thread): void {
  const detailKey = threadQueries.detail(spaceId, thread.root.conversationId, thread.root.id).queryKey;
  queryClient.setQueryData(detailKey, (current) =>
    current === undefined ? thread : { ...thread, root: newerMessage(current.root, thread.root) },
  );
  reloadAfterFetch(queryClient, detailKey);
  void queryClient.invalidateQueries({ queryKey: threadQueries.list(spaceId).queryKey, exact: true });
  reloadUnread(queryClient);
}

// Die Person folgt dem Thread nicht mehr; die Antwort darauf trägt nichts.
export function dropThreadFollow(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  rootId: string,
): void {
  const thread = queryClient.getQueryData(threadQueries.detail(spaceId, conversationId, rootId).queryKey);
  if (thread !== undefined) {
    adoptThread(queryClient, spaceId, { ...thread, following: false, unreadCount: 0 });
  }
}

// Die Nachricht, wie der Cache sie gerade kennt: als Antwort ihres Threads, im Verlauf ihrer Konversation oder als Ausgangsnachricht eines geöffneten Threads.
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

// Eine neue (`created`), bearbeitete oder gelöschte Nachricht, auch eine, an der sich Reactions oder der Thread geändert haben. `change` nennt bei einer Reaction, wer sie gesetzt oder entfernt hat.
export function applyMessage(
  queryClient: QueryClient,
  spaceId: string,
  incoming: Message,
  created: boolean,
  change?: ReactionChange,
): void {
  const ownMemberId = ownMemberIdIn(queryClient, spaceId);
  const message = withOwnChange(incoming, change, ownMemberId);
  const own = message.author.id === ownMemberId;
  if (message.threadRootId !== null) {
    applyReply(queryClient, spaceId, message, message.threadRootId, created, own);
    return;
  }
  const conversationId = message.conversationId;
  const listKey = conversationQueries.list(spaceId).queryKey;
  const list = shownList(queryClient, spaceId);
  const knownLastSeq = list?.items.find((entry) => entry.id === conversationId)?.lastSeq ?? null;

  placeInto(queryClient, messageQueries.history(spaceId, conversationId).queryKey, message, created, knownLastSeq);
  if (own) {
    settleOutgoing(queryClient, messageQueries.outbox(spaceId, conversationId).queryKey, message.clientId);
  }

  if (!created) {
    applyRoot(queryClient, spaceId, message);
    return;
  }
  const mentioned = message.mentionsAll || message.mentions.some((member) => member.id === ownMemberId);
  const muted = spaceMuted(queryClient.getQueryData(unreadQueries.counts().queryKey), spaceId);
  const counted = countMessage(list, conversationId, message.seq, own, mentioned, muted);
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
        bumpSpaceUnread(queryClient, spaceId, counted.mentions);
      } else if (own) {
        // Mit der eigenen Nachricht (aus einem anderen Tab) rückt der Lesestand ans Ende: Was dort ungelesen war, zählt nicht mehr, und wie viel das war, weiß nur der Server.
        reloadUnread(queryClient);
      }
      return;
    case "uncertain":
      forgetList(queryClient, spaceId);
      reloadUnreadSoon(queryClient);
      return;
  }
}

let unreadReload: ReturnType<typeof setTimeout> | null = null;

// Fragt die Zähler neu, für alles, was bis dahin eintrifft, einmal: In einer belebten stummen Konversation fragte sonst jede Nachricht.
function reloadUnreadSoon(queryClient: QueryClient): void {
  if (unreadReload !== null) {
    return;
  }
  unreadReload = setTimeout(() => {
    unreadReload = null;
    reloadUnread(queryClient);
  }, UNREAD_RELOAD_PACE_MS);
}

// Die Stufe, die die Person für eine Konversation gewählt hat, aus der Antwort auf die eigene Wahl: Mit ihr ändert sich, was im Space als ungelesen zählt.
export function applyNotificationLevel(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  level: NotificationLevel,
): void {
  changeList(queryClient, spaceId, (list) => withNotificationLevel(list, conversationId, level));
  const detailKey = conversationQueries.detail(spaceId, conversationId).queryKey;
  if (queryClient.getQueryData(detailKey) === undefined) {
    // Noch nichts geladen: Ein Einzelabruf, der unterwegs ist, begann vor der Wahl und fragt neu.
    void queryClient.invalidateQueries({ queryKey: detailKey, exact: true });
    return;
  }
  // Ein Einzelabruf, der noch unterwegs ist, begann vor der Wahl und brächte die alte Stufe zurück.
  const fetching = queryClient.isFetching({ queryKey: detailKey, exact: true }) > 0;
  if (fetching) {
    void queryClient.cancelQueries({ queryKey: detailKey, exact: true });
  }
  queryClient.setQueryData(detailKey, (conversation) =>
    conversation === undefined ? conversation : levelled(conversation, level),
  );
  if (fetching) {
    // Was er sonst mitbrachte (ein gleichzeitiges `conversation.changed`: Name, Archiv), holt ein neuer Abruf, der die Wahl kennt, auch in die Liste. Scheitert er, lädt die Liste neu (reloadConversation).
    reloadConversation(queryClient, spaceId, conversationId).catch(() => {});
  }
}

// Der Lesestand einer Konversation, vom eigenen Aufruf oder von einem anderen Gerät. `mentionCount`: in wie vielen der ungelesenen Nachrichten die Person danach erwähnt ist.
export function applyReadState(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  lastReadSeq: number,
  mentionCount?: number,
): void {
  const list = shownList(queryClient, spaceId);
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
  if (changesMuted(list, next)) {
    // Gefolgte Threads einer stummen Konversation zählen am Space nicht: Das rechnet nur der Server aus der Stufe neu. So auch nach `/mute` und einer Wahl in einem anderen Tab.
    reloadUnread(queryClient);
  }
}

// Ob eine Konversation, die in beiden Listen steht, stumm geworden ist oder es nicht mehr ist.
function changesMuted(before: ConversationList, after: ConversationList): boolean {
  const muted = new Map(before.items.map((entry) => [entry.id, isMuted(entry)]));
  return after.items.some((entry) => muted.has(entry.id) && muted.get(entry.id) !== isMuted(entry));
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
      return;
    }
    // Ob die Konversation stumm wurde oder wieder laut ist, zeigt die Antwort auch so; die Liste lädt sie nicht in die Zähler.
    const list = shownList(queryClient, spaceId);
    const next = list === undefined ? undefined : change(list);
    if (list !== undefined && next !== undefined && changesMuted(list, next)) {
      reloadUnread(queryClient);
    }
    void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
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
      forgetThreads(queryClient, spaceId);
      return null;
    }
    void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
    // Ob sich die Stufe geändert hat, sagt hier niemand: Die Zähler laden mit, die Liste allein brächte sie nicht.
    reloadUnread(queryClient);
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
  const fetching = queryClient.isFetching({ queryKey: detailKey, exact: true }) > 0;
  if (fetching) {
    void queryClient.cancelQueries({ queryKey: detailKey, exact: true });
  }
  queryClient.setQueryData(detailKey, conversation);
  if (fetching) {
    // Was er sonst mitbrachte (ein gleichzeitiges `conversation.changed`), holt ein neuer Abruf, der die Aktion kennt. Scheitert er, lädt die Liste neu (reloadConversation).
    reloadConversation(queryClient, spaceId, conversation.id).catch(() => {});
  }
  void queryClient.invalidateQueries({ queryKey: conversationKeys.channels(spaceId) });
}

// Mit einer Konversation gehen ihre Threads: Der Zähler „Threads“ und die Ansicht dazu führten sie sonst weiter, bis zufällig etwas anderes sie neu lädt.
function forgetThreads(queryClient: QueryClient, spaceId: string): void {
  void queryClient.invalidateQueries({ queryKey: threadQueries.list(spaceId).queryKey, exact: true });
  reloadUnread(queryClient);
}

// Die Person hat die Konversation verlassen oder gelöscht. Was von ihr geladen ist, gilt nicht mehr; nachgeladen wird nichts, denn wer noch hinsieht, bekäme „nicht gefunden“.
export function dropConversation(queryClient: QueryClient, spaceId: string, conversationId: string): void {
  changeList(queryClient, spaceId, (list) => withoutConversation(list, conversationId));
  forgetThreads(queryClient, spaceId);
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
