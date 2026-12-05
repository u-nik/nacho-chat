import { Link } from "@tanstack/react-router";
import { Archive, Check, Hash } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import type { BrowseJoin } from "./use-browse-join";

interface ChannelRowProps {
  space: Space;
  channel: Conversation;
  actions: BrowseJoin;
}

// Ein öffentlicher Channel unter „Channels durchstöbern“: was er ist, und der Weg hinein.
export function ChannelRow({ space, channel, actions }: ChannelRowProps) {
  const messages = useMessages();
  const texts = messages.channel.browse;
  const joined = channel.membership !== null;
  const archived = channel.archivedAt !== null;
  const about = channel.topic !== "" ? channel.topic : channel.description;
  const joining = actions.joiningId === channel.id;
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
      {/* Wird es eng, rücken die Zeichen unter den Namen und die Aktion unter die Zeile, statt den Namen zu verdrängen. */}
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
            {messages.conversation.members(channel.memberCount)}
          </span>
          {about !== "" && (
            <span className="truncate" data-testid="channel-row-about">
              {about}
            </span>
          )}
        </p>
      </div>
      {/* Einem archivierten Channel tritt niemand bei; ansehen lässt er sich. */}
      {joined || archived ? (
        <Link
          to="/s/$slug/c/$conversationId"
          params={{ slug: space.slug, conversationId: channel.id }}
          aria-label={texts.openChannel(channel.name)}
          aria-disabled={actions.joiningId !== null}
          className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "ml-auto")}
          data-testid="channel-open"
        >
          {texts.open}
        </Link>
      ) : (
        <Button
          size="sm"
          className="ml-auto"
          aria-label={texts.joinChannel(channel.name)}
          aria-busy={joining}
          disabled={actions.joiningId !== null}
          onClick={() => actions.join(channel)}
          data-testid="channel-join"
        >
          {joining ? texts.joining : texts.join}
        </Button>
      )}
    </li>
  );
}
