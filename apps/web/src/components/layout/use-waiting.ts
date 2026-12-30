import { useQueries, useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { listCounts, type Waiting, waitingAcross } from "@/lib/conversations";
import { activityQueries } from "@/lib/queries/activity";
import { conversationQueries } from "@/lib/queries/conversations";
import { savedQueries } from "@/lib/queries/saved";
import { spaceQueries } from "@/lib/queries/spaces";
import { unreadQueries } from "@/lib/queries/unread";
import { dueCount } from "@/lib/saved";
import { isInUse } from "@/lib/spaces";

// What waits in all of the person's Spaces together, counted as the Space rail counts it (space-rail-item.tsx), and what
// only the sidebar of the Space shown counts: the mentions in the activity and the reminders that are due. In a narrow
// window both are in the drawer, and the button that opens it says so.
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
  // Observed like the sidebar does, which is not there while the drawer is closed: events keep them current only then.
  const own = shown === null || !isInUse(shown) ? [] : [shown.id];
  const inActivity = useQueries({ queries: own.map((spaceId) => activityQueries.unread(spaceId)) })[0]?.data;
  const due = useQueries({
    queries: own.map((spaceId) => ({
      ...savedQueries.marks(spaceId),
      select: dueCount,
    })),
  })[0]?.data;
  const waiting = waitingAcross(spaces, counts, shown?.id ?? null, listed, inActivity?.mentionCount);
  return due === undefined || due === 0 ? waiting : [...waiting, { kind: "due", count: due }];
}
