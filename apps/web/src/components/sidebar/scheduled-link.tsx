import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarClock, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { scheduledQueries } from "@/lib/queries/scheduled";
import { scheduledCounts } from "@/lib/scheduling";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { SIDEBAR_LINK } from "./sidebar-link";

// The way to the person's scheduled messages; the counter says how many there are and how many of them failed. It
// appears once the list is there: if the list does not load (an older server during a rollout does not know it), the
// link stays, without a counter.
export function ScheduledLink({ space }: { space: Space }) {
  const texts = useMessages().scheduled;
  const { data } = useQuery(scheduledQueries.list(space.id));
  const counts = data === undefined ? null : scheduledCounts(data.items);
  return (
    <Link
      to="/s/$slug/scheduled"
      params={{ slug: space.slug }}
      className={cn(SIDEBAR_LINK, "shrink-0", counts !== null && counts.failed > 0 && "text-foreground")}
      data-testid="nav-scheduled"
      data-count={counts?.total}
      data-failed={counts?.failed}
    >
      <CalendarClock aria-hidden="true" />
      {texts.title}
      {counts !== null && counts.total > 0 && (
        <span className="ml-auto flex items-center gap-1">
          <span className="sr-only">{texts.count(counts.total, counts.failed)}</span>
          {counts.failed > 0 && (
            <Badge variant="danger" aria-hidden="true" data-testid="scheduled-failed-count">
              <TriangleAlert className="text-danger" />
              {counts.failed}
            </Badge>
          )}
          <Badge variant="neutral" aria-hidden="true" data-testid="scheduled-count">
            {counts.total}
          </Badge>
        </span>
      )}
    </Link>
  );
}
