import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { components } from "../api/schema";
import { isMuted } from "../conversations.ts";

type ConversationList = components["schemas"]["ConversationList"];

// Followed threads of a muted conversation do not count on the Space, and only the server computes that. The watcher
// sees every new state of a conversation list, whichever way it arrives (the person's own choice, an event, a fetch of
// the list, in any order): if a conversation there has become muted or is no longer muted, the counters (`counts`)
// reload, and `onChange` learns of which list.
export function watchMuting(
  queryClient: QueryClient,
  lists: readonly string[],
  counts: QueryKey,
  onChange: (list: QueryKey) => void = () => {},
): () => void {
  // Per list, which of its conversations were muted in the last state. A discarded list keeps its entry: its next fetch
  // compares against it.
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
      onChange(event.query.queryKey);
    }
  });
}
