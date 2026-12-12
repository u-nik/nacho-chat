import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { MessagesSquare } from "lucide-react";
import { Badge } from "@/components/ui/badge";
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
          <Badge aria-hidden="true" variant="count" className="ml-auto" data-testid="threads-unread">
            {unreadBadge(unread)}
          </Badge>
          <span className="sr-only">{texts.unreadTotal(unread)}</span>
        </>
      )}
    </Link>
  );
}
