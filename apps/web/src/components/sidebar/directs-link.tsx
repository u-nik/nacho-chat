import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { MessageCircle } from "lucide-react";
import { useEffect, useRef } from "react";
import { useDirectsWay } from "@/components/directs/use-directs-way";
import { isChannel, mentionTotal, unreadTotal } from "@/lib/conversations";
import { requestDirectsFocus, takeDirectsFocus } from "@/lib/directs-in-view";
import { conversationQueries } from "@/lib/queries/conversations";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { SidebarCounters } from "./sidebar-counters";
import { SIDEBAR_LINK, SIDEBAR_UNREAD } from "./sidebar-link";

// The way to the list of all direct messages. What is unread in them counts as in the collapsed section (specification
// 3.24): the messages first, then the mentions.
export function DirectsLink({ space }: { space: Space }) {
  const texts = useMessages().directs;
  const way = useDirectsWay(space);
  const { data } = useQuery(conversationQueries.list(space.id));
  const directs = data?.items.filter((conversation) => !isChannel(conversation)) ?? [];
  const counts = { unread: unreadTotal(directs), mentions: mentionTotal(directs) };
  // Its counters do not pop while one of them is open (ConversationLink).
  const reading = useParams({
    strict: false,
    select: (params) => directs.some((conversation) => conversation.id === params.conversationId),
  });
  const link = useRef<HTMLAnchorElement>(null);
  // Back from the list, whose way back is gone, and focus with it.
  useEffect(() => {
    if (takeDirectsFocus("entry")) {
      link.current?.focus();
    }
  }, []);
  return (
    <Link
      ref={link}
      {...way}
      className={cn(SIDEBAR_LINK, "shrink-0", counts.unread > 0 && SIDEBAR_UNREAD)}
      onClick={() => requestDirectsFocus("back")}
      data-testid="nav-directs"
      data-unread={counts.unread}
      data-mentions={counts.mentions}
    >
      <MessageCircle aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{texts.title}</span>
      <SidebarCounters
        counts={counts}
        pop={!reading}
        testIds={{ unread: "directs-link-unread", mentions: "directs-link-mentions" }}
      />
    </Link>
  );
}
