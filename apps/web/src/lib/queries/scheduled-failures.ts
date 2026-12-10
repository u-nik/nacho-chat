import type { QueryClient } from "@tanstack/react-query";
import type { components } from "../api/schema";
import { newlyFailed } from "../scheduling.ts";

type ScheduledMessage = components["schemas"]["ScheduledMessage"];
type ScheduledMessageList = components["schemas"]["ScheduledMessageList"];

// Sees every new state of a list of scheduled messages, whichever way it arrives (an event, a reload after an
// interruption or after the person's own action, opening the view), and reports each message that has failed since the
// list's previous state once. Per list it remembers only the last state; a discarded list keeps it, so that its next
// fetch compares against it. `since`: from when on a failure counts for a list this tab has not seen before.
export function watchScheduledFailures(
  queryClient: QueryClient,
  lists: readonly string[],
  since: number,
  onFailed: (spaceId: string, failed: ScheduledMessage[]) => void,
): () => void {
  const seen = new Map<string, readonly ScheduledMessage[]>();
  return queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.action.type !== "success" ||
      !lists.every((part, index) => event.query.queryKey[index] === part)
    ) {
      return;
    }
    const list = queryClient.getQueryData<ScheduledMessageList>(event.query.queryKey);
    // A list's key is `lists` followed by its Space (scheduledQueries.list).
    const spaceId = event.query.queryKey[lists.length];
    if (list === undefined || typeof spaceId !== "string") {
      return;
    }
    const failed = newlyFailed(seen.get(event.query.queryHash), list.items, since);
    seen.set(event.query.queryHash, list.items);
    if (failed.length > 0) {
      onFailed(spaceId, failed);
    }
  });
}
