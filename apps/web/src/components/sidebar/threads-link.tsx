import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { MessagesSquare } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { usePop } from "@/components/ui/use-pop";
import { spaceThreads, unreadBadge } from "@/lib/conversations";
import { unreadQueries } from "@/lib/queries/unread";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { SIDEBAR_LINK, SIDEBAR_UNREAD } from "./sidebar-link";

// The way to the threads the person follows; the counter says how many of them have new replies.
export function ThreadsLink({ space }: { space: Space }) {
  const texts = useMessages().threads;
  const { data: counts } = useQuery(unreadQueries.counts());
  const unread = spaceThreads(counts, space.id);
  // Not while a thread is open: the replies there count until its read state comes back (ConversationLink).
  const threadOpen = useSearch({ strict: false, select: (search) => search.thread !== undefined });
  const pop = usePop(unreadBadge(unread), counts !== undefined && !threadOpen);
  return (
    <Link
      to="/s/$slug/threads"
      params={{ slug: space.slug }}
      className={cn(SIDEBAR_LINK, "shrink-0", unread > 0 && SIDEBAR_UNREAD)}
      data-testid="nav-threads"
      data-unread={unread}
    >
      <MessagesSquare aria-hidden="true" />
      {texts.title}
      {unread > 0 && (
        <>
          <Badge
            key={pop}
            aria-hidden="true"
            variant="count"
            className={cn("ml-auto", pop > 0 && "animate-pop")}
            data-testid="threads-unread"
          >
            {unreadBadge(unread)}
          </Badge>
          <span className="sr-only">{texts.unreadTotal({ count: unread })}</span>
        </>
      )}
    </Link>
  );
}
