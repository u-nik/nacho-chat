import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { reloadAfterFetch } from "../queries/changes.ts";

// What is switched on in a channel, or whether it can start there, has changed (`workflows.changed`, and
// `conversation.changed` for the channel and its members; specification 3.25, 5.8): its list of workflows, which the
// composer's start menu and the channel's dialog show, is stale at once, so that whatever shows it next loads it afresh.
// Everybody in the channel hears the event at the same moment: a list that is shown reloads after its own delay.
export function workflowsChanged(
  queryClient: QueryClient,
  queryKey: QueryKey,
  spread: (reload: () => void) => void,
): void {
  const list = { queryKey, exact: true };
  void queryClient.invalidateQueries({ ...list, refetchType: "none" });
  // A fetch under way read the list before this change: its answer would clear the mark.
  reloadAfterFetch(queryClient, queryKey);
  spread(() => void queryClient.refetchQueries({ ...list, type: "active" }));
}
