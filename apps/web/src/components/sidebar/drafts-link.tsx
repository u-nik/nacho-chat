import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Clock, TriangleAlert } from "lucide-react";
import { useWaitingDrafts } from "@/components/drafts/use-draft-sync";
import { Badge } from "@/components/ui/badge";
import { usePop } from "@/components/ui/use-pop";
import { draftQueries } from "@/lib/queries/drafts";
import { scheduledQueries } from "@/lib/queries/scheduled";
import { scheduledCounts } from "@/lib/scheduling";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { SIDEBAR_LINK } from "./sidebar-link";

// The way to everything the person has not sent: the drafts and the scheduled messages. The counter says how many there
// are, except for the draft in a composer that is open, and how many scheduled ones failed. It leads to the tab that
// holds something, to the failed messages first. Without the lists (an older server during a rollout does not know
// them), the link stays and counts what this device knows.
export function DraftsLink({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.drafts;
  const { data } = useQuery(scheduledQueries.list(space.id));
  const { data: saved } = useQuery(draftQueries.list(space.id));
  const drafts = useWaitingDrafts(space.id).count;
  const { total: scheduled, failed } = data === undefined ? { total: 0, failed: 0 } : scheduledCounts(data.items);
  const total = drafts + scheduled;
  const loaded = data !== undefined && saved !== undefined;
  const failedPop = usePop(String(failed), loaded);
  const totalPop = usePop(String(total), loaded);
  const counts = [
    ...(drafts > 0 ? [texts.count({ count: drafts })] : []),
    ...(scheduled > 0
      ? [
          failed > 0
            ? messages.scheduled.countFailed({ total: scheduled, failed })
            : messages.scheduled.count({ total: scheduled }),
        ]
      : []),
  ];
  return (
    <Link
      to="/s/$slug/drafts"
      params={{ slug: space.slug }}
      search={failed > 0 || (drafts === 0 && scheduled > 0) ? { tab: "scheduled" } : {}}
      activeOptions={{ includeSearch: false }}
      className={cn(SIDEBAR_LINK, "shrink-0", failed > 0 && "text-foreground")}
      data-testid="nav-drafts"
      data-count={loaded ? total : undefined}
      data-drafts={saved === undefined ? undefined : drafts}
      data-scheduled={data === undefined ? undefined : scheduled}
      data-failed={data === undefined ? undefined : failed}
    >
      <Clock aria-hidden="true" />
      <span className="truncate">{texts.title}</span>
      {total > 0 && (
        <span className="ml-auto flex items-center gap-1">
          <span className="sr-only">{counts.join(", ")}</span>
          {failed > 0 && (
            <Badge
              key={`failed-${failedPop}`}
              variant="danger"
              aria-hidden="true"
              className={cn(failedPop > 0 && "animate-pop")}
              data-testid="scheduled-failed-count"
            >
              <TriangleAlert className="text-danger" />
              {failed}
            </Badge>
          )}
          <Badge
            key={`total-${totalPop}`}
            aria-hidden="true"
            variant="count"
            className={cn(totalPop > 0 && "animate-pop")}
            data-testid="drafts-count"
          >
            {total}
          </Badge>
        </span>
      )}
    </Link>
  );
}
