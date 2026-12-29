import { Link } from "@tanstack/react-router";
import { Archive, Check, Hash } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import type { BrowseActions } from "./use-browse-actions";

interface ChannelRowProps {
  space: Space;
  channel: Conversation;
  actions: BrowseActions;
}

// A public channel under "Browse channels": what it is, the way in and the way out.
export function ChannelRow({ space, channel, actions }: ChannelRowProps) {
  const messages = useMessages();
  const texts = messages.channel.browse;
  const joined = channel.membership !== null;
  const archived = channel.archivedAt !== null;
  const about = channel.topic !== "" ? channel.topic : channel.description;
  const joining = actions.joiningId === channel.id;
  const leaving = actions.leavingId === channel.id;
  return (
    <li
      className="flex flex-wrap items-center gap-3 px-4 py-3"
      data-testid="channel-row"
      data-conversation-id={channel.id}
      data-name={channel.name}
      data-joined={joined}
      data-archived={archived}
    >
      <span
        aria-hidden="true"
        className="flex size-10 shrink-0 items-center justify-center rounded-full border border-border bg-surface-raised text-muted"
      >
        <Hash className="size-4" />
      </span>
      {/* When space runs short, the badges move below the name and the action below the row, instead of crowding out
          the name. */}
      <div className="flex min-w-32 flex-1 flex-col">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-label">
          <span className="min-w-0 truncate" data-testid="channel-row-name">
            {channel.name}
          </span>
          {joined && (
            <Badge variant="muted" data-testid="channel-row-joined">
              <Check aria-hidden="true" />
              {texts.joined}
            </Badge>
          )}
          {archived && (
            <Badge variant="warning" data-testid="channel-row-archived">
              <Archive aria-hidden="true" />
              {messages.conversation.archived}
            </Badge>
          )}
        </p>
        <p className="flex min-w-0 items-center gap-2 text-caption text-muted">
          <span className="shrink-0" data-testid="channel-row-members" data-count={channel.memberCount}>
            {messages.conversation.members({ count: channel.memberCount })}
          </span>
          {about !== "" && (
            <span className="truncate" data-testid="channel-row-about">
              {about}
            </span>
          )}
        </p>
      </div>
      <div className="ml-auto flex items-center gap-2">
        {/* Nobody leaves the main channel. */}
        {joined && !channel.isMain && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={texts.leaveChannel({ name: channel.name })}
            aria-busy={leaving}
            disabled={actions.busy}
            onClick={() => actions.leave(channel)}
            data-testid="channel-leave"
          >
            {leaving ? texts.leaving : texts.leave}
          </Button>
        )}
        {/* Nobody joins an archived channel; it can be viewed. */}
        {joined || archived ? (
          <Link
            to="/s/$slug/c/$conversationId"
            params={{ slug: space.slug, conversationId: channel.id }}
            aria-label={texts.openChannel({ name: channel.name })}
            // Disabled for mouse and keyboard: without a target, Enter leads nowhere either.
            disabled={actions.busy}
            className={buttonVariants({ variant: "secondary", size: "sm" })}
            data-testid="channel-open"
          >
            {texts.open}
          </Link>
        ) : (
          <Button
            size="sm"
            aria-label={texts.joinChannel({ name: channel.name })}
            aria-busy={joining}
            disabled={actions.busy}
            onClick={() => actions.join(channel)}
            data-testid="channel-join"
          >
            {joining ? texts.joining : texts.join}
          </Button>
        )}
      </div>
    </li>
  );
}
