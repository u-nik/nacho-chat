import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { components } from "../api/schema";
import { isMuted } from "../conversations.ts";

type ConversationList = components["schemas"]["ConversationList"];

// Gefolgte Threads einer stummen Konversation zählen am Space nicht, und das rechnet nur der Server. Der Wächter sieht jeden neuen Stand einer Liste der Konversationen, gleich auf welchem Weg er kommt (eigene Wahl, Event, Abruf der Liste, in jeder Reihenfolge): Ist dort eine Konversation stumm geworden oder nicht mehr, laden die Zähler (`counts`) neu.
export function watchMuting(queryClient: QueryClient, lists: readonly string[], counts: QueryKey): () => void {
  // Je Liste, welche ihrer Konversationen beim letzten Stand stumm waren. Eine verworfene Liste behält ihren Eintrag: Ihr nächster Abruf vergleicht damit.
  const seen = new Map<string, Map<string, boolean>>();
  return queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.action.type !== "success" ||
      !lists.every((part, index) => event.query.queryKey[index] === part)
    ) {
      return;
    }
    const list = queryClient.getQueryData<ConversationList>(event.query.queryKey);
    if (list === undefined) {
      return;
    }
    const muted = new Map(list.items.map((entry) => [entry.id, isMuted(entry)]));
    const before = seen.get(event.query.queryHash);
    seen.set(event.query.queryHash, muted);
    if (before !== undefined && [...muted].some(([id, now]) => before.has(id) && before.get(id) !== now)) {
      void queryClient.invalidateQueries({ queryKey: counts, exact: true });
    }
  });
}
