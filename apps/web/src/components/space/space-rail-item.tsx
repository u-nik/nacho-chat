import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { spaceUnread, unreadBadge, unreadTotal } from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import { unreadQueries } from "@/lib/queries/unread";
import { useMessages } from "@/messages";
import type { ConversationList, Space } from "@/types";
import { SpaceIcon } from "./space-icon";

const selectUnread = (list: ConversationList) => unreadTotal(list.items);

// Ein Space in der Space-Leiste; der aktive trägt eine Marke am Rand, ein gelöschter ein Zeichen, Ungelesenes einen Zähler.
export function SpaceRailItem({ space }: { space: Space }) {
  const messages = useMessages();
  const deleted = space.deletion != null;
  // Nur lesen: Steht die Liste der Konversationen im Cache (der gezeigte Space), ist ihre Summe genauer als der Zähler aller Spaces.
  const listed = useQuery({ ...conversationQueries.list(space.id), enabled: false, select: selectUnread }).data;
  const counts = useQuery(unreadQueries.counts()).data;
  const unread = deleted ? 0 : (listed ?? spaceUnread(counts, space.id));
  const name = deleted ? messages.shell.deletedSpace(space.name) : space.name;
  const label = unread > 0 ? messages.shell.spaceWithUnread(name, unread) : name;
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
    >
      <span
        aria-hidden="true"
        className="absolute top-1/2 -left-3 hidden h-6 w-1 -translate-y-1/2 rounded-full bg-foreground group-aria-[current=page]:block"
      />
      <SpaceIcon
        name={space.name}
        icon={space.icon}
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
      {unread > 0 && (
        <span
          aria-hidden="true"
          className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1 text-caption text-accent-foreground"
          data-testid="space-unread"
        >
          {unreadBadge(unread)}
        </span>
      )}
    </Link>
  );
}
