import type { QueryClient } from "@tanstack/react-query";
import { conversationKeys, conversationQueries } from "@/lib/queries/conversations";
import { memberQueries } from "@/lib/queries/members";
import { messageKeys } from "@/lib/queries/messages";
import { spaceQueries } from "@/lib/queries/spaces";
import { applyMessage, applyReadState, reloadConversation } from "@/lib/queries/sync";
import { unreadQueries } from "@/lib/queries/unread";
import type { RealtimeEvent } from "./events";

// Was in der Zwischenzeit geschah, fehlt: Was gerade niemand zeigt, wird verworfen statt später veraltet gezeigt; alles Sichtbare lädt neu.
export function reloadAfterInterruption(queryClient: QueryClient): void {
  queryClient.removeQueries({ queryKey: messageKeys.histories(), type: "inactive" });
  queryClient.removeQueries({ queryKey: conversationKeys.lists(), type: "inactive" });
  void queryClient.invalidateQueries();
}

// Eine Konversation ist neu, geändert oder gelöscht. Betroffen ist nur, wer sie in seiner Liste hat oder gerade ansieht.
function conversationChanged(queryClient: QueryClient, spaceId: string, conversationId: string): void {
  // In einem Space, dem die Person nicht mehr angehört, gibt es für sie nichts nachzuladen.
  const spaces = queryClient.getQueryData(spaceQueries.list().queryKey);
  const member = spaces?.items.some((space) => space.id === spaceId) ?? false;
  if (!member) {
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
  }
}

// Die einzige Stelle, die Events in den Query-Cache überträgt. `hello` trägt nichts für den Cache.
export function applyEvent(queryClient: QueryClient, event: RealtimeEvent): void {
  switch (event.type) {
    case "hello":
      return;
    case "resync":
      reloadAfterInterruption(queryClient);
      return;
    case "message.created":
    case "message.updated":
      applyMessage(queryClient, event.spaceId, event.message, event.type === "message.created");
      return;
    case "read.updated":
      applyReadState(queryClient, event.spaceId, event.conversationId, event.lastReadSeq);
      return;
    case "conversation.changed":
      conversationChanged(queryClient, event.spaceId, event.conversationId);
      return;
    case "conversations.changed":
      void queryClient.invalidateQueries({ queryKey: conversationQueries.list(event.spaceId).queryKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: unreadQueries.counts().queryKey });
      // Welchen Channels die Person angehört, steht auch unter „Channels durchstöbern“.
      void queryClient.invalidateQueries({ queryKey: conversationKeys.channels(event.spaceId) });
      return;
    case "members.changed":
      void queryClient.invalidateQueries({ queryKey: memberQueries.list(event.spaceId).queryKey });
      // Direktnachrichten heißen nach ihren Teilnehmern und zeigen deren Status; die Mitglieder eines Channels tragen Namen und Status.
      void queryClient.invalidateQueries({ queryKey: conversationQueries.list(event.spaceId).queryKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: conversationKeys.memberLists() });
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
