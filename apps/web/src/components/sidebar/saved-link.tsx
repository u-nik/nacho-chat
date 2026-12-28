import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bookmark } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { usePop } from "@/components/ui/use-pop";
import { savedQueries } from "@/lib/queries/saved";
import { dueCount } from "@/lib/saved";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { SIDEBAR_LINK, SIDEBAR_UNREAD } from "./sidebar-link";

// The way to what the person saved for later; the counter says how many of the reminders are due. It appears once the
// entries are there: if they do not load (an older server during a rollout does not know them), the link stays, without
// a counter.
export function SavedLink({ space }: { space: Space }) {
  const texts = useMessages().saved;
  const { data } = useQuery(savedQueries.marks(space.id));
  const due = data === undefined ? 0 : dueCount(data);
  const pop = usePop(String(due), data !== undefined);
  return (
    <Link
      to="/s/$slug/saved"
      params={{ slug: space.slug }}
      className={cn(SIDEBAR_LINK, "shrink-0", due > 0 && SIDEBAR_UNREAD)}
      data-testid="nav-saved"
      data-count={data?.items.length}
      data-due={data === undefined ? undefined : due}
    >
      <Bookmark aria-hidden="true" />
      {texts.title}
      {due > 0 && (
        <>
          <Badge
            key={pop}
            aria-hidden="true"
            variant="count"
            className={cn("ml-auto", pop > 0 && "animate-pop")}
            data-testid="saved-due-count"
          >
            {due}
          </Badge>
          <span className="sr-only">{texts.due({ count: due })}</span>
        </>
      )}
    </Link>
  );
}
