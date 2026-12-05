import { Archive, Ban } from "lucide-react";
import { usePageTitle } from "@/components/layout/use-page-title";
import { Badge } from "@/components/ui/badge";
import { inactiveParticipants, isChannel } from "@/lib/conversations";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ConversationIcon } from "./conversation-icon";
import { useConversationName } from "./use-conversation-name";

interface ConversationHeaderProps {
  space: Space;
  conversation: Conversation;
}

// Die Kopfzeile einer Konversation: Name, Thema, Zahl der Mitglieder und was an ihr besonders ist. Sie setzt den Titel des Fensters.
export function ConversationHeader({ space, conversation }: ConversationHeaderProps) {
  const messages = useMessages();
  const texts = messages.conversation;
  const name = useConversationName(space)(conversation);
  const channel = isChannel(conversation);
  const inactive = inactiveParticipants(conversation, space.membership.memberId);
  const lone = inactive.length === 1 && conversation.kind === "dm" ? inactive[0] : undefined;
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
      {/* Rechts ist Platz für das Menü der Konversation. */}
    </header>
  );
}
