import { useInfiniteQuery } from "@tanstack/react-query";
import { hasUnread } from "@/lib/conversations";
import { threadQueries } from "@/lib/queries/threads";
import { unreadReplies } from "@/lib/threads";
import type { Conversation, Space } from "@/types";

// Whether anything in the shown conversation is unread, its followed threads included. Those its history loads
// (useUnreadReplies); this only looks at them.
export function useConversationUnread(space: Space, conversation: Conversation): boolean {
  const threads = useInfiniteQuery({ ...threadQueries.inConversation(space.id, conversation.id), enabled: false }).data;
  return hasUnread([conversation]) || unreadReplies(threads?.pages ?? [], conversation.id).size > 0;
}
