import { Archive, Ban } from "lucide-react";
import type { ChannelActions } from "@/components/channel/use-channel-actions";
import { usePageTitle } from "@/components/layout/use-page-title";
import { MemberPresence } from "@/components/members/member-presence";
import { NotificationLevelMenu } from "@/components/notifications/notification-level-menu";
import { Badge } from "@/components/ui/badge";
import { channelMenu } from "@/lib/channels";
import { directPeer, inactiveParticipants, isChannel } from "@/lib/conversations";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ConversationIcon } from "./conversation-icon";
import { ConversationMenu } from "./conversation-menu";
import { useConversationName } from "./use-conversation-name";

interface ConversationHeaderProps {
  space: Space;
  conversation: Conversation;
  actions: ChannelActions;
}

// Die Kopfzeile einer Konversation: Name, Thema, Zahl der Mitglieder, was an ihr besonders ist, für ihre Mitglieder die Stufe der Benachrichtigungen und bei Channels das Menü. Sie setzt den Titel des Fensters.
export function ConversationHeader({ space, conversation, actions }: ConversationHeaderProps) {
  const messages = useMessages();
  const texts = messages.conversation;
  const name = useConversationName(space)(conversation);
  const channel = isChannel(conversation);
  const inactive = inactiveParticipants(conversation, space.membership.memberId);
  const lone = inactive.length === 1 && conversation.kind === "dm" ? inactive[0] : undefined;
  const peer = directPeer(conversation, space.membership.memberId);
  const menu = channelMenu(space.membership, conversation);
  usePageTitle(channel ? texts.channelTitle(name) : name, space.name);
  return (
    <header
      className="flex min-h-16 shrink-0 items-center gap-3 border-b border-border px-6 py-3"
      data-testid="conversation-header"
      data-kind={conversation.kind}
    >
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <h1 className="flex min-w-0 items-center gap-2 text-title">
          <ConversationIcon kind={conversation.kind} className="size-4 shrink-0 text-muted" />
          <span className="sr-only">{texts.kinds[conversation.kind]}</span>
          <span className="truncate" data-testid="conversation-name">
            {name}
          </span>
          {peer !== undefined && <MemberPresence spaceId={space.id} memberId={peer.id} />}
          {conversation.archivedAt !== null && (
            <Badge variant="warning" data-testid="conversation-archived">
              <Archive aria-hidden="true" />
              {texts.archived}
            </Badge>
          )}
          {inactive.length > 0 && (
            <Badge variant="warning" data-testid="conversation-inactive">
              <Ban aria-hidden="true" />
              {lone === undefined ? texts.inactive : messages.members.status[lone.status]}
            </Badge>
          )}
        </h1>
        <p className="flex min-w-0 items-center gap-2 text-caption text-muted">
          {conversation.kind !== "dm" && (
            <span className="shrink-0" data-testid="conversation-members" data-count={conversation.memberCount}>
              {texts.members(conversation.memberCount)}
            </span>
          )}
          {conversation.topic !== "" && (
            <span className="truncate" data-testid="conversation-topic">
              {conversation.topic}
            </span>
          )}
        </p>
      </div>
      <NotificationLevelMenu space={space} conversation={conversation} />
      {menu !== null && <ConversationMenu space={space} conversation={conversation} menu={menu} actions={actions} />}
    </header>
  );
}
