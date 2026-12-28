import { useQuery } from "@tanstack/react-query";
import { hasUnread, spaceThreads } from "@/lib/conversations";
import { activityQueries } from "@/lib/queries/activity";
import { conversationQueries } from "@/lib/queries/conversations";
import { unreadQueries } from "@/lib/queries/unread";
import type { Space } from "@/types";

// Whether anything in the shown Space is unread, in a muted conversation or a followed thread as well. A mention through
// a group, in a thread the person does not follow, counts in the activity alone; a keyword there counts nowhere
// (specification 3.13).
export function useSpaceUnread(space: Space): boolean {
  const list = useQuery(conversationQueries.list(space.id)).data;
  const counts = useQuery(unreadQueries.counts()).data;
  const inActivity = useQuery(activityQueries.unread(space.id)).data?.mentionCount ?? 0;
  return hasUnread(list?.items ?? []) || spaceThreads(counts, space.id) > 0 || inActivity > 0;
}
