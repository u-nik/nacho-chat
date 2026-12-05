import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { hasErrorCode } from "@/lib/api/errors";
import { conversationQueries } from "@/lib/queries/conversations";
import { reloadConversation } from "@/lib/queries/sync";
import type { Conversation, Space } from "@/types";

export type ConversationState =
  | { status: "ready"; conversation: Conversation }
  | { status: "pending" }
  // Es gibt sie für dieses Mitglied nicht mehr: gelöscht, privat geworden oder aus einem privaten Channel entfernt.
  | { status: "gone" };

// Die Konversation zur Adresse: aus der eigenen Liste, sonst einzeln geladen (ein öffentlicher Channel, dem man nicht angehört). `departing`: Die Person verlässt oder löscht sie gerade selbst; dann wird nicht mehr nach ihr gefragt.
export function useConversation(space: Space, conversationId: string, departing: boolean): ConversationState {
  const queryClient = useQueryClient();
  const spaceId = space.id;
  const list = useSuspenseQuery(conversationQueries.list(spaceId));
  const own = list.data.items.find((entry) => entry.id === conversationId);
  // Was nur seine Mitglieder sehen (privater Channel, Direktnachricht), ist für die Person weg, sobald es nicht mehr in der eigenen Liste steht. Nachfragen brächte nur „nicht gefunden“.
  const closed = own !== undefined && own.kind !== "public";
  const [wasClosed, setWasClosed] = useState(closed);
  if (own !== undefined && closed !== wasClosed) {
    setWasClosed(closed);
  }
  const lost = own === undefined && wasClosed;
  const asking = own === undefined && !lost && !departing;
  const detail = useQuery({
    ...conversationQueries.detail(spaceId, conversationId),
    enabled: asking,
    throwOnError: (error) => !hasErrorCode(error, "not_found"),
  });
  // Der Einzelabruf nennt die Person Mitglied, die Liste führt die Konversation nicht: Einer der beiden Stände ist älter. Welcher, zeigt erst ein neuer Abruf.
  const unsettled = asking && detail.data !== undefined && detail.data.membership !== null;
  // Der Stand der Liste, zu dem der Widerspruch besteht; null ohne Widerspruch.
  const unsettledAt = unsettled ? list.dataUpdatedAt : null;

  // Mit jedem Stand der Liste, der den Widerspruch nicht auflöst, noch einmal: Eine Antwort, die älter ist als das, was die Liste seither erfahren hat, trägt `reloadConversation` nicht ein.
  useEffect(() => {
    if (unsettledAt !== null) {
      // Scheitert der Abruf, lädt die Liste neu (reloadConversation); mehr ist hier nicht zu tun.
      reloadConversation(queryClient, spaceId, conversationId).catch(() => {});
    }
  }, [queryClient, spaceId, conversationId, unsettledAt]);

  if (own !== undefined) {
    return { status: "ready", conversation: own };
  }
  if (departing) {
    return { status: "pending" };
  }
  if (lost || detail.isError) {
    return { status: "gone" };
  }
  return detail.data === undefined || unsettled
    ? { status: "pending" }
    : { status: "ready", conversation: detail.data };
}
