import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Ban, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { usePop } from "@/components/ui/use-pop";
import { listCounts, spaceCounts, unreadBadge, waitingIn } from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import { unreadQueries } from "@/lib/queries/unread";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { SpaceIcon } from "./space-icon";

// A Space in the Space rail; the active one carries a mark at the edge, a border and a shadow, a deleted or suspended
// one an icon, unread messages a counter that names the mentions, on the accent's gradient, when there are any. Unread
// messages and followed threads with new replies are counted.
export function SpaceRailItem({ space }: { space: Space }) {
  const messages = useMessages();
  const deleted = space.deletion != null;
  const suspended = !deleted && space.suspension != null;
  const ClosedIcon = deleted ? Trash2 : Ban;
  const shown = useParams({ strict: false, select: (params) => params.slug === space.slug });
  // Read only, and only for the Space shown: events and fetches keep its list complete, and the list's sum is more
  // precise than the counter of all Spaces. Nobody observes the other Spaces' lists here; otherwise they would stay in
  // the cache without anyone reloading them.
  const list = useQuery({
    ...conversationQueries.list(space.id),
    enabled: false,
    subscribed: shown,
    select: listCounts,
  });
  const counts = useQuery(unreadQueries.counts()).data;
  const { unread, mentions, threads } = spaceCounts(space, counts, shown ? list.data : undefined);
  const total = unread + threads;
  // With mentions, the counter names them: they are addressed to the person.
  const badge = mentions > 0 ? `@${unreadBadge(mentions)}` : unreadBadge(total);
  // Not while one of its conversations is open, for the same reason as there (ConversationLink).
  const reading = useParams({
    strict: false,
    select: (params) => params.slug === space.slug && params.conversationId !== undefined,
  });
  const pop = usePop(badge, counts !== undefined && (!shown || list.data !== undefined) && !reading);
  const name = deleted
    ? messages.shell.deletedSpace({ name: space.name })
    : suspended
      ? messages.shell.suspendedSpace({ name: space.name })
      : space.name;
  const waiting = waitingIn(unread, threads, mentions).map((entry) =>
    messages.shell.waiting[entry.kind]({ count: entry.count }),
  );
  const label = [name, ...waiting].join(", ");
  return (
    <Link
      to="/s/$slug"
      params={{ slug: space.slug }}
      aria-label={label}
      title={label}
      className="group relative flex items-center justify-center rounded-surface pointer-coarse:min-h-touch pointer-coarse:min-w-touch"
      data-testid="space-rail-item"
      data-slug={space.slug}
      data-icon={space.icon}
      data-deleted={deleted}
      data-suspended={suspended}
      data-unread={unread}
      data-mentions={mentions}
      data-threads={threads}
    >
      <span
        aria-hidden="true"
        className="absolute top-1/2 -left-3 hidden h-6 w-1 -translate-y-1/2 rounded-full bg-foreground group-aria-[current=page]:block"
      />
      <SpaceIcon
        id={space.id}
        name={space.name}
        icon={space.icon}
        src={space.iconUrl}
        // Hovered it rises by 2 px, pressed it gives way (DESIGN.md, Focus and motion).
        className="transition duration-(--dur-2) group-hover:shadow-raised motion-safe:ease-spring group-aria-[current=page]:border-2 group-aria-[current=page]:border-foreground group-aria-[current=page]:shadow-raised group-data-[deleted=true]:opacity-50 group-data-[suspended=true]:opacity-50 motion-safe:group-hover:-translate-y-0.5 motion-safe:group-active:scale-96"
      />
      {(deleted || suspended) && (
        <span
          aria-hidden="true"
          className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full border border-border bg-surface text-danger"
        >
          <ClosedIcon className="size-3" />
        </span>
      )}
      {total > 0 && (
        <Badge
          key={pop}
          aria-hidden="true"
          variant={mentions > 0 ? "mention" : "count"}
          className={cn("absolute -top-2 -right-2", pop > 0 && "animate-pop")}
          data-testid="space-unread"
        >
          {badge}
        </Badge>
      )}
    </Link>
  );
}
