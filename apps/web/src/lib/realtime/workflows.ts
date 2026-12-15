import type { QueryClient, QueryKey } from "@tanstack/react-query";

// What is switched on in a channel has changed (`workflows.changed`, specification 3.25): its list of workflows, which
// the composer's start menu and the channel's dialog show, is stale at once, so that whatever shows it next loads it
// afresh. Everybody in the channel hears the event at the same moment: a list that is shown reloads after its own delay.
export function workflowsChanged(
  queryClient: QueryClient,
  queryKey: QueryKey,
  spread: (reload: () => void) => void,
): void {
  const list = { queryKey, exact: true };
  void queryClient.invalidateQueries({ ...list, refetchType: "none" });
  spread(() => void queryClient.refetchQueries({ ...list, type: "active" }));
}
