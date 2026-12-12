import { Link, useParams } from "@tanstack/react-router";
import { Archive, Ban, BellOff, Bot } from "lucide-react";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { Badge } from "@/components/ui/badge";
import { usePop } from "@/components/ui/use-pop";
import { inactiveParticipants, isMuted, reportedUnread, unreadBadge, withBot } from "@/lib/conversations";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ConversationAvatar } from "./conversation-avatar";
import { SIDEBAR_LINK, SIDEBAR_UNREAD } from "./sidebar-link";
import { endChannelDrag, startChannelDrag } from "./use-channel-drop";

interface ConversationLinkProps {
  space: Space;
  conversation: Conversation;
  name: string;
  // A channel can be dragged into a channel group or back out of one.
  draggable?: boolean;
}

// A conversation in the sidebar. Unread messages show in the name, semibold and in the color, and additionally in the
// counter, mentions in a separate counter before it; archived channels, direct messages without an active counterpart
// and muted conversations carry an icon. A muted one does not signal unread messages, but it does signal mentions.
export function ConversationLink({ space, conversation, name, draggable = false }: ConversationLinkProps) {
  const messages = useMessages();
  const muted = isMuted(conversation);
  const unread = reportedUnread(conversation);
  const mentions = conversation.membership?.mentionCount ?? 0;
  const archived = conversation.archivedAt !== null;
  const inactive = inactiveParticipants(conversation, space.membership.memberId);
  const lone = inactive.length === 1 && conversation.kind === "dm" ? inactive[0] : undefined;
  // The open conversation's counters do not pop: whoever reads at its end would see them pop and vanish with every
  // message, until the read state comes back.
  const open = useParams({ strict: false, select: (params) => params.conversationId === conversation.id });
  const mentionPop = usePop(unreadBadge(mentions), !open);
  const unreadPop = usePop(unreadBadge(unread), !open);
  return (
    <Link
      to="/s/$slug/c/$conversationId"
      params={{ slug: space.slug, conversationId: conversation.id }}
      className={cn(SIDEBAR_LINK, "shrink-0", unread > 0 && SIDEBAR_UNREAD)}
      // Without it the browser's own drag of a link stays (to a tab, to the bookmarks); `false` would turn that off.
      draggable={draggable || undefined}
      onDragStart={draggable ? (event) => startChannelDrag(event, conversation.id) : undefined}
      onDragEnd={draggable ? endChannelDrag : undefined}
      data-testid="conversation-link"
      data-conversation-id={conversation.id}
      data-kind={conversation.kind}
      data-name={name}
      data-unread={unread}
      data-mentions={mentions}
      data-archived={archived}
      data-inactive={inactive.length > 0}
      data-muted={muted}
    >
      {/* A direct message shows whom it is with; a channel its kind. */}
      {conversation.kind === "dm" || conversation.kind === "group_dm" ? (
        <ConversationAvatar space={space} conversation={conversation} />
      ) : (
        <ConversationIcon kind={conversation.kind} />
      )}
      {conversation.kind === "private" && <span className="sr-only">{messages.conversation.kinds.private}</span>}
      {/* A muted conversation stays as readable as any other: it carries its icon and never stands out as unread. */}
      <span
        className={cn("truncate", (archived || inactive.length > 0) && "opacity-50")}
        data-testid="conversation-link-name"
      >
        {name}
      </span>
      {withBot(conversation, space.membership.memberId) && (
        <>
          <Bot aria-hidden="true" data-testid="conversation-link-bot" />
          <span className="sr-only">{messages.members.bot}</span>
        </>
      )}
      {muted && (
        <>
          <BellOff aria-hidden="true" />
          <span className="sr-only">{messages.notify.level.muted}</span>
        </>
      )}
      {archived && (
        <>
          <Archive aria-hidden="true" />
          <span className="sr-only">{messages.conversation.archived}</span>
        </>
      )}
      {inactive.length > 0 && (
        <>
          <Ban aria-hidden="true" />
          <span className="sr-only">
            {lone === undefined ? messages.conversation.inactive : messages.members.status[lone.status]}
          </span>
        </>
      )}
      {/* Mentions sit separately before the counter: they are addressed to the person. */}
      {mentions > 0 && (
        <>
          <Badge
            key={mentionPop}
            aria-hidden="true"
            variant="mention"
            className={cn("ml-auto", mentionPop > 0 && "animate-pop")}
            data-testid="mention-count"
          >
            @{unreadBadge(mentions)}
          </Badge>
          <span className="sr-only">{messages.sidebar.mentions(mentions)}</span>
        </>
      )}
      {unread > 0 && (
        <>
          <Badge
            key={unreadPop}
            aria-hidden="true"
            variant="count"
            className={cn(mentions === 0 && "ml-auto", unreadPop > 0 && "animate-pop")}
            data-testid="unread-count"
          >
            {unreadBadge(unread)}
          </Badge>
          <span className="sr-only">{messages.sidebar.unread(unread)}</span>
        </>
      )}
    </Link>
  );
}
