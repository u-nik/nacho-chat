import { useQueries, useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { listCounts, type Waiting, waitingAcross } from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import { spaceQueries } from "@/lib/queries/spaces";
import { unreadQueries } from "@/lib/queries/unread";

// What waits in all of the person's Spaces together, counted as the Space rail counts it (space-rail-item.tsx). In a
// narrow window the rail is in the drawer, and the button that opens it says so.
export function useWaiting(): Waiting[] {
  const slug = useParams({ strict: false, select: (params) => params.slug });
  const spaces = useQuery(spaceQueries.list()).data?.items ?? [];
  const counts = useQuery(unreadQueries.counts()).data;
  const shown = spaces.find((space) => space.slug === slug) ?? null;
  // Read only, as in the rail: the sidebar keeps the shown Space's list current.
  const listed = useQueries({
    queries: (shown === null ? [] : [shown.id]).map((spaceId) => ({
      ...conversationQueries.list(spaceId),
      enabled: false,
      select: listCounts,
    })),
  })[0]?.data;
  return waitingAcross(spaces, counts, shown?.id ?? null, listed);
}
