import { Link } from "@tanstack/react-router";
import { Archive, Ban, BellOff, Bot } from "lucide-react";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { MemberPresence } from "@/components/members/member-presence";
import { Badge } from "@/components/ui/badge";
import { directPeer, inactiveParticipants, isMuted, reportedUnread, unreadBadge, withBot } from "@/lib/conversations";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { SIDEBAR_LINK } from "./sidebar-link";

interface ConversationLinkProps {
  space: Space;
  conversation: Conversation;
  name: string;
}

// A conversation in the sidebar. Unread messages show in the name, in bold and in the color, and additionally in the
// counter, mentions in a separate counter before it; archived channels, direct messages without an active counterpart and muted conversations
// carry an icon. A muted one does not signal unread messages, but it does signal mentions.
export function ConversationLink({ space, conversation, name }: ConversationLinkProps) {
  const messages = useMessages();
  const muted = isMuted(conversation);
  const unread = reportedUnread(conversation);
  const mentions = conversation.membership?.mentionCount ?? 0;
  const archived = conversation.archivedAt !== null;
  const inactive = inactiveParticipants(conversation, space.membership.memberId);
  const lone = inactive.length === 1 && conversation.kind === "dm" ? inactive[0] : undefined;
  const peer = directPeer(conversation, space.membership.memberId);
  return (
    <Link
      to="/s/$slug/c/$conversationId"
      params={{ slug: space.slug, conversationId: conversation.id }}
      className={cn(SIDEBAR_LINK, "shrink-0", unread > 0 && "text-foreground")}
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
      {/* In a direct message with an active counterpart, their presence sits in place of the icon. */}
      {peer === undefined ? (
        <ConversationIcon kind={conversation.kind} />
      ) : (
        <MemberPresence
          spaceId={space.id}
          memberId={peer.id}
          fallback={<ConversationIcon kind={conversation.kind} />}
        />
      )}
      {conversation.kind === "private" && <span className="sr-only">{messages.conversation.kinds.private}</span>}
      {/* A muted conversation stays as readable as any other: it carries its icon and never stands out as unread. */}
      <span
        className={cn("truncate", unread > 0 && "font-bold", (archived || inactive.length > 0) && "opacity-50")}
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
        <Badge
          variant="warning"
          className="ml-auto"
          aria-label={messages.sidebar.mentions(mentions)}
          data-testid="mention-count"
        >
          @{unreadBadge(mentions)}
        </Badge>
      )}
      {unread > 0 && (
        <Badge
          variant="accent"
          className={mentions > 0 ? undefined : "ml-auto"}
          aria-label={messages.sidebar.unread(unread)}
          data-testid="unread-count"
        >
          {unreadBadge(unread)}
        </Badge>
      )}
    </Link>
  );
}
