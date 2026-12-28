import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Activity } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { usePop } from "@/components/ui/use-pop";
import { unreadBadge } from "@/lib/conversations";
import { activityQueries } from "@/lib/queries/activity";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { SIDEBAR_LINK, SIDEBAR_UNREAD } from "./sidebar-link";

// The way to what concerned the person; the counter says how many mentions of them are unread. If it does not load (an
// older server during a rollout does not know it), the link stays, without a counter.
export function ActivityLink({ space }: { space: Space }) {
  const texts = useMessages().activity;
  const { data } = useQuery(activityQueries.unread(space.id));
  const unread = data?.mentionCount ?? 0;
  const pop = usePop(unreadBadge(unread), data !== undefined);
  return (
    <Link
      to="/s/$slug/activity"
      params={{ slug: space.slug }}
      className={cn(SIDEBAR_LINK, "shrink-0", unread > 0 && SIDEBAR_UNREAD)}
      data-testid="nav-activity"
      data-unread={data === undefined ? undefined : unread}
    >
      <Activity aria-hidden="true" />
      {texts.title}
      {unread > 0 && (
        <>
          <Badge
            key={pop}
            aria-hidden="true"
            variant="mention"
            className={cn("ml-auto", pop > 0 && "animate-pop")}
            data-testid="activity-unread"
          >
            {unreadBadge(unread)}
          </Badge>
          <span className="sr-only">{texts.unreadTotal({ count: unread })}</span>
        </>
      )}
    </Link>
  );
}
