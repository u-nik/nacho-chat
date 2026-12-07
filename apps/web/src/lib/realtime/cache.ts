import type { QueryClient } from "@tanstack/react-query";
import { SPACE_RELOAD_SPREAD_MS } from "@/constants/chat";
import { fetchSettled, isObserved, reloadAfterFetch } from "@/lib/queries/changes";
import { conversationKeys, conversationQueries } from "@/lib/queries/conversations";
import { emojiKeys } from "@/lib/queries/emoji";
import { highlightKeys } from "@/lib/queries/highlight";
import { memberQueries } from "@/lib/queries/members";
import { messageKeys, messageQueries } from "@/lib/queries/messages";
import { spaceQueries } from "@/lib/queries/spaces";
import {
  applyMessage,
  applyReadState,
  forgetList,
  reloadConversation,
  reloadUnread,
  showsList,
} from "@/lib/queries/sync";
import { threadKeys, threadQueries } from "@/lib/queries/threads";
import { unreadQueries } from "@/lib/queries/unread";
import type { RealtimeEvent } from "./events";

// Was der Browser selbst errechnet oder aus dem Build lädt, ändert keine Unterbrechung.
const LOCAL: readonly unknown[] = [highlightKeys.all()[0], emojiKeys.all()[0]];

// Was in der Zwischenzeit geschah, fehlt: Was gerade niemand zeigt, wird verworfen statt später veraltet gezeigt; alles Sichtbare vom Server lädt neu.
export function reloadAfterInterruption(queryClient: QueryClient): void {
  queryClient.removeQueries({ queryKey: messageKeys.histories(), type: "inactive" });
  queryClient.removeQueries({ queryKey: threadKeys.replies(), type: "inactive" });
  // Ein Thread öffnet an seinem Lesestand: Ein alter Stand zeigte die Linie „Neu“ nicht und meldete Ungesehenes als gelesen.
  queryClient.removeQueries({ queryKey: threadKeys.details(), type: "inactive" });
  queryClient.removeQueries({ queryKey: conversationKeys.lists(), type: "inactive" });
  void queryClient.invalidateQueries({ predicate: (query) => !LOCAL.includes(query.queryKey[0]) });
}

// Ob der Space in der Liste der Person steht. In einem, dem sie nicht mehr angehört oder in dem sie deaktiviert ist, gibt es für sie nichts nachzuladen.
function isMemberOf(queryClient: QueryClient, spaceId: string): boolean {
  const spaces = queryClient.getQueryData(spaceQueries.list().queryKey);
  return spaces?.items.some((space) => space.id === spaceId) ?? false;
}

// Eine Konversation ist neu, geändert oder gelöscht. Betroffen ist nur, wer sie in seiner Liste hat oder gerade ansieht.
function conversationChanged(queryClient: QueryClient, spaceId: string, conversationId: string): void {
  if (!isMemberOf(queryClient, spaceId)) {
    return;
  }
  // Unter „Channels durchstöbern“ steht jeder öffentliche Channel, auch einer, dem die Person nicht angehört.
  void queryClient.invalidateQueries({ queryKey: conversationKeys.channels(spaceId) });
  const list = queryClient.getQueryData(conversationQueries.list(spaceId).queryKey);
  const listed = list?.items.some((entry) => entry.id === conversationId) ?? false;
  const viewed = queryClient.getQueryState(conversationQueries.detail(spaceId, conversationId).queryKey) !== undefined;
  if (listed || viewed) {
    // Scheitert der Abruf, lädt die Liste neu (reloadConversation); mehr ist hier nicht zu tun.
    reloadConversation(queryClient, spaceId, conversationId).catch(() => {});
  } else if (!showsList(queryClient, spaceId)) {
    // Ohne die Liste des Space weiß niemand, ob die Konversation zu den eigenen zählte: Wurde sie gelöscht, fällt ihr Ungelesenes aus dem Zähler des Space. Ein öffentlicher Channel ändert sich für den ganzen Space im selben Augenblick; gefragt wird deshalb verteilt.
    spread(() => reloadUnread(queryClient));
  }
}

// Was jeder Browser eines Space im selben Augenblick hört, beantwortet jeder nach einer eigenen, zufälligen Frist: Sonst fragten alle zugleich.
function spread(reload: () => void): void {
  setTimeout(reload, Math.random() * SPACE_RELOAD_SPREAD_MS);
}

// Der Person gehören andere Konversationen an als bisher. Das Event kommt an, sobald die Verbindung den neuen folgt; ein Verlauf, der vorher lud (ein Channel, in den die Person eben aufgenommen wurde), kann eine Bearbeitung verpasst haben.
function conversationsChanged(queryClient: QueryClient, spaceId: string): void {
  const listKey = conversationQueries.list(spaceId).queryKey;
  const list = { queryKey: listKey, exact: true };
  void queryClient.invalidateQueries({ queryKey: unreadQueries.counts().queryKey });
  // Ein Thread zählt nur, solange man seiner Konversation angehört.
  void queryClient.invalidateQueries({ queryKey: threadQueries.list(spaceId).queryKey, exact: true });
  // Welchen Channels die Person angehört, steht auch unter „Channels durchstöbern“.
  void queryClient.invalidateQueries({ queryKey: conversationKeys.channels(spaceId) });
  // Die Verläufe des Space gelten als veraltet und laden beim nächsten Zeigen. Was gerade zu sehen ist, lädt erst mit der neuen Liste: Nach einem Verlauf, aus dem die Person eben ging, zu fragen brächte nur einen Fehler.
  const histories = { queryKey: messageKeys.historiesOf(spaceId) };
  for (const query of queryClient.getQueryCache().findAll(histories)) {
    if (!query.isActive()) {
      // Ein Loader holt den Verlauf gerade, und noch zeigt ihn niemand: Das Ende des Abrufs nähme die Marke wieder weg.
      reloadAfterFetch(queryClient, query.queryKey);
    }
  }
  void queryClient.invalidateQueries({ ...histories, refetchType: "none" });
  if (!isObserved(queryClient, listKey)) {
    // Die Liste zeigt niemand: Sie fällt weg und lädt frisch, wenn der Space wieder erscheint. Ein Loader läse sonst aus ihr eine Konversation, der die Person nicht mehr angehört.
    forgetList(queryClient, spaceId);
    return;
  }
  void (async () => {
    await queryClient.invalidateQueries(list);
    // Ein zweites Event oder eine eigene Aktion löst den Abruf womöglich ab; dann zählt der, der ihm folgt.
    await fetchSettled(queryClient, listKey);
    const state = queryClient.getQueryState(listKey);
    if (state === undefined || state.status !== "success" || state.isInvalidated) {
      return;
    }
    for (const entry of queryClient.getQueryData(listKey)?.items ?? []) {
      // Auch ein Abruf, der schon läuft, begann womöglich, bevor die Verbindung folgte: Er wird abgelöst.
      const history = { queryKey: messageQueries.history(spaceId, entry.id).queryKey, exact: true };
      void queryClient.refetchQueries({ ...history, type: "active" });
    }
  })();
}

// Mit den Mitgliedern eines Space ändert sich, was seine Konversationen zeigen: Direktnachrichten heißen nach ihren Teilnehmern und zeigen deren Status, Channels zählen ihre Mitglieder, und für den Beitritt zu den Standard-Channels gibt es kein Event je Channel. Die Liste lädt verteilt nach.
function membersChanged(queryClient: QueryClient, spaceId: string): void {
  void queryClient.invalidateQueries({ queryKey: memberQueries.list(spaceId).queryKey });
  // Die Mitglieder eines Channels tragen Namen und Status; neu lädt, was davon offen ist.
  void queryClient.invalidateQueries({ queryKey: conversationKeys.memberLists() });
  spread(() => {
    void (async () => {
      // Bis die Frist um ist, kann die Person selbst den Space verloren haben: Das Event galt dann auch ihr. Lädt ihre Liste der Spaces gerade, zählt die neue.
      await fetchSettled(queryClient, spaceQueries.list().queryKey);
      if (!isMemberOf(queryClient, spaceId)) {
        return;
      }
      void queryClient.invalidateQueries({ queryKey: conversationQueries.list(spaceId).queryKey, exact: true });
      // Ein öffentlicher Channel, den jemand ansieht, ohne ihm anzugehören, steht in keiner Liste.
      void queryClient.invalidateQueries({ queryKey: conversationKeys.details() });
    })();
  });
}

// Ein Thread ist für die Person etwas anderes als bisher: Es gibt eine neue Antwort in einem, dem sie folgt, oder sie folgt, entfolgt oder hat dort gelesen (auf einem anderen Gerät).
function threadsChanged(queryClient: QueryClient, spaceId: string, conversationId: string, messageId: string): void {
  void queryClient.invalidateQueries({ queryKey: threadQueries.list(spaceId).queryKey, exact: true });
  const detail = { queryKey: threadQueries.detail(spaceId, conversationId, messageId).queryKey, exact: true };
  if (isObserved(queryClient, detail.queryKey)) {
    void queryClient.invalidateQueries(detail);
  } else if (queryClient.isFetching(detail) > 0) {
    // Der Thread öffnet gerade: Sein Abruf begann vor diesem Event.
    reloadAfterFetch(queryClient, detail.queryKey);
  } else {
    // Niemand zeigt den Thread: Sein Stand fällt weg, statt beim nächsten Öffnen kurz als der aktuelle zu gelten. Aus ihm entstünde die Linie „Neu“ an der falschen Stelle oder gar nicht.
    queryClient.removeQueries(detail);
  }
  // Eine Antwort in einem belebten Thread hören alle, die ihm folgen, im selben Augenblick; nach den Zählern fragt jeder nach einer eigenen Frist.
  spread(() => reloadUnread(queryClient));
}

// Die einzige Stelle, die Events in den Query-Cache überträgt. `hello` trägt nichts für den Cache; was flüchtig ist (`typing`, `presence`), steht in den Stores daneben, `notification.created` meldet der Browser (notifier.ts) und `file.blocked` ein Toast (blocked-file.ts); den neuen Stand der Datei bringt `message.updated`.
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
      return;
    case "read.updated":
      applyReadState(queryClient, event.spaceId, event.conversationId, event.lastReadSeq, event.mentionCount);
      return;
    case "threads.changed":
      threadsChanged(queryClient, event.spaceId, event.conversationId, event.messageId);
      return;
    case "typing":
    case "presence":
    case "notification.created":
    case "file.blocked":
      return;
    case "conversation.changed":
      conversationChanged(queryClient, event.spaceId, event.conversationId);
      return;
    case "conversations.changed":
      conversationsChanged(queryClient, event.spaceId);
      return;
    case "members.changed":
      membersChanged(queryClient, event.spaceId);
      return;
    case "space.changed":
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey, exact: true });
      return;
    case "memberships.changed":
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: unreadQueries.counts().queryKey });
      return;
  }
}
