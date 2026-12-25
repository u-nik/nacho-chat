import { useQuery } from "@tanstack/react-query";
import { hasUnread, spaceThreads } from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import { unreadQueries } from "@/lib/queries/unread";
import type { Space } from "@/types";

// Whether anything in the shown Space is unread, in a muted conversation or a followed thread as well.
export function useSpaceUnread(space: Space): boolean {
  const list = useQuery(conversationQueries.list(space.id)).data;
  const counts = useQuery(unreadQueries.counts()).data;
  return hasUnread(list?.items ?? []) || spaceThreads(counts, space.id) > 0;
}
