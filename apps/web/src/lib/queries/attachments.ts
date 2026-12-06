import type { QueryClient } from "@tanstack/react-query";
import { hasErrorCode } from "@/lib/api/errors";
import { attachmentConversations, discardAttachments } from "@/lib/attachment-store";
import { takesAttachments } from "@/lib/attachments";
import { isObserved } from "./changes";
import { conversationQueries } from "./conversations";
import { spaceQueries } from "./spaces";

// Ob die Konversation für die Person noch ein Eingabefeld hat. Die Liste des Space zählt nur, solange sie jemand zeigt: Dann halten Events sie aktuell. Sonst fragt der Server.
async function stillTakesAttachments(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
): Promise<boolean> {
  const spaces = queryClient.getQueryData(spaceQueries.list().queryKey);
  const space = spaces?.items.find((entry) => entry.id === spaceId);
  if (spaces !== undefined && (space === undefined || space.deletion != null)) {
    return false;
  }
  const listKey = conversationQueries.list(spaceId).queryKey;
  const list = isObserved(queryClient, listKey) ? queryClient.getQueryData(listKey) : undefined;
  if (list !== undefined) {
    return takesAttachments(list.items.find((entry) => entry.id === conversationId));
  }
  try {
    const detail = conversationQueries.detail(spaceId, conversationId);
    return takesAttachments(await queryClient.fetchQuery({ ...detail, staleTime: 0 }));
  } catch (error) {
    // Gibt es sie für die Person nicht mehr, hat sie kein Feld. Scheitert nur der Abruf, bleiben die Dateien.
    return !hasErrorCode(error, "not_found") && !hasErrorCode(error, "forbidden");
  }
}

// Verwirft Dateien an Eingabefeldern, die es nicht mehr gibt: Die Konversation ist archiviert oder gelöscht, oder die Person gehört ihr oder ihrem Space nicht mehr an. Sonst hielten sie das Neuladen auf einen neuen Build für immer auf.
export async function dropOrphanedAttachments(queryClient: QueryClient): Promise<void> {
  for (const { spaceId, conversationId } of attachmentConversations()) {
    if (!(await stillTakesAttachments(queryClient, spaceId, conversationId))) {
      discardAttachments(conversationId);
    }
  }
}
