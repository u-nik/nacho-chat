import { type InfiniteData, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useHistoryVisible } from "@/components/message/use-history-visible";
import { type ActivityFilter, showsReactions, visitDue } from "@/lib/activity";
import { $api } from "@/lib/api/client";
import { isRetryable } from "@/lib/api/errors";
import { adoptVisit } from "@/lib/queries/activity";
import type { ActivityList } from "@/types";

const VISIT_PATH = "/api/v1/spaces/{spaceId}/activity/visit";
const VISIT_RETRIES = 2;

// Tells the server up to where the person has seen their activity, as soon as they have a list with the reactions in
// front of them: from then on, only later ones are new, on all their devices. Without an error message: the next visit
// tells it again.
export function useActivityVisit(
  spaceId: string,
  filter: ActivityFilter,
  list: InfiniteData<ActivityList> | undefined,
): void {
  const queryClient = useQueryClient();
  const attentive = useHistoryVisible();
  const { mutate: visit } = $api.useMutation("put", VISIT_PATH, {
    retry: (failures, error) => failures < VISIT_RETRIES && isRetryable(error),
    onSuccess: (kept, variables) => adoptVisit(queryClient, variables.params.path.spaceId, kept.visitedAt),
  });
  const due = attentive && list !== undefined && showsReactions(filter) ? visitDue(list) : null;
  useEffect(() => {
    if (due !== null) {
      visit({ params: { path: { spaceId } }, body: { visitedAt: due } });
    }
  }, [due, visit, spaceId]);
}
