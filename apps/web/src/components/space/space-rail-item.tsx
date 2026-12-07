import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import {
  mentionTotal,
  spaceMentions,
  spaceThreads,
  spaceUnread,
  unreadBadge,
  unreadTotal,
  waitingIn,
} from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import { unreadQueries } from "@/lib/queries/unread";
import { useMessages } from "@/messages";
import type { ConversationList, Space } from "@/types";
import { SpaceIcon } from "./space-icon";

const selectCounts = (list: ConversationList) => ({
  unread: unreadTotal(list.items),
  mentions: mentionTotal(list.items),
});

// A Space in the Space rail; the active one carries a mark at the edge, a deleted one an icon, unread messages a
// counter that names the mentions when there are any. Unread messages and followed threads with new replies are
// counted.
export function SpaceRailItem({ space }: { space: Space }) {
  const messages = useMessages();
  const deleted = space.deletion != null;
  const shown = useParams({ strict: false, select: (params) => params.slug === space.slug });
  // Read only, and only for the Space shown: events and fetches keep its list complete, and the list's sum is more
  // precise than the counter of all Spaces. Nobody observes the other Spaces' lists here; otherwise they would stay in
  // the cache without anyone reloading them.
  const list = useQuery({
    ...conversationQueries.list(space.id),
    enabled: false,
    subscribed: shown,
    select: selectCounts,
  });
  const listed = shown ? list.data : undefined;
  const counts = useQuery(unreadQueries.counts()).data;
  const unread = deleted ? 0 : (listed?.unread ?? spaceUnread(counts, space.id));
  const mentions = deleted ? 0 : (listed?.mentions ?? spaceMentions(counts, space.id));
  const threads = deleted ? 0 : spaceThreads(counts, space.id);
  const total = unread + threads;
  const name = deleted ? messages.shell.deletedSpace(space.name) : space.name;
  const waiting = waitingIn(unread, threads, mentions).map((entry) => messages.shell.waiting[entry.kind](entry.count));
  const label = messages.shell.spaceLabel(name, waiting);
  return (
    <Link
      to="/s/$slug"
      params={{ slug: space.slug }}
      aria-label={label}
      title={label}
      className="group relative flex rounded-control"
      data-testid="space-rail-item"
      data-slug={space.slug}
      data-icon={space.icon}
      data-deleted={deleted}
      data-unread={unread}
      data-mentions={mentions}
      data-threads={threads}
    >
      <span
        aria-hidden="true"
        className="absolute top-1/2 -left-3 hidden h-6 w-1 -translate-y-1/2 rounded-full bg-foreground group-aria-[current=page]:block"
      />
      <SpaceIcon
        name={space.name}
        icon={space.icon}
        src={space.iconUrl}
        className="transition-colors group-hover:bg-surface-raised group-aria-[current=page]:border-foreground group-data-[deleted=true]:opacity-50"
      />
      {deleted && (
        <span
          aria-hidden="true"
          className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full border border-border bg-surface text-danger"
        >
          <Trash2 className="size-3" />
        </span>
      )}
      {total > 0 && (
        <span
          aria-hidden="true"
          className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1 text-caption text-accent-foreground"
          data-testid="space-unread"
        >
          {/* With mentions, the counter names them: they are addressed to the person. */}
          {mentions > 0 ? `@${unreadBadge(mentions)}` : unreadBadge(total)}
        </span>
      )}
    </Link>
  );
}
