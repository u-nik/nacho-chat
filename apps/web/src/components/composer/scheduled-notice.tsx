import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarClock } from "lucide-react";
import { scheduledQueries } from "@/lib/queries/scheduled";
import { scheduledIn } from "@/lib/scheduling";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

interface ScheduledNoticeProps {
  space: Space;
  conversationId: string;
}

// Above the conversation's composer: how many of the person's messages are scheduled for this conversation, replies in
// its threads included. It reads the list that the sidebar loads and asks the server nothing itself: while the list
// loads or if it fails, there is no notice.
export function ScheduledNotice({ space, conversationId }: ScheduledNoticeProps) {
  const texts = useMessages().scheduled;
  const { data } = useQuery({ ...scheduledQueries.list(space.id), enabled: false });
  const count = data === undefined ? 0 : scheduledIn(data.items, conversationId);
  if (count === 0) {
    return null;
  }
  return (
    <p className="flex items-center gap-2 text-caption text-muted" data-testid="composer-scheduled" data-count={count}>
      <CalendarClock aria-hidden="true" className="size-4 shrink-0" />
      <Link
        to="/s/$slug/drafts"
        params={{ slug: space.slug }}
        search={{ tab: "scheduled" }}
        className="rounded-control underline underline-offset-2 hover:text-foreground"
      >
        {texts.inConversation({ count })}
      </Link>
    </p>
  );
}
