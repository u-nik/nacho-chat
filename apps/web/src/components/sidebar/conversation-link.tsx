import { Link } from "@tanstack/react-router";
import { Archive, Ban } from "lucide-react";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { MemberPresence } from "@/components/members/member-presence";
import { Badge } from "@/components/ui/badge";
import { directPeer, inactiveParticipants, unreadBadge } from "@/lib/conversations";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { SIDEBAR_LINK } from "./sidebar-link";

interface ConversationLinkProps {
  space: Space;
  conversation: Conversation;
  name: string;
}

// Eine Konversation in der Seitenleiste. Ungelesenes zeigt der Name und zusätzlich der Zähler, Erwähnungen ein eigener davor; archivierte Channels und Direktnachrichten ohne aktives Gegenüber tragen ein Zeichen.
export function ConversationLink({ space, conversation, name }: ConversationLinkProps) {
  const messages = useMessages();
  const unread = conversation.membership?.unreadCount ?? 0;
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
    >
      {/* Bei einer Direktnachricht mit einem aktiven Gegenüber steht dessen Status an der Stelle des Zeichens. */}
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
      <span className={cn("truncate", (archived || inactive.length > 0) && "opacity-50")}>{name}</span>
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
      {/* Erwähnungen stehen eigens vor dem Zähler: In ihnen ist die Person gemeint. */}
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
