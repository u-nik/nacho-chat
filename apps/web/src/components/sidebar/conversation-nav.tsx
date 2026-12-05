import { useSuspenseQuery } from "@tanstack/react-query";
import { useId } from "react";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { conversationSections } from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ConversationLink } from "./conversation-link";

interface SectionProps {
  space: Space;
  title: string;
  empty: string;
  conversations: Conversation[];
  nameOf: (conversation: Conversation) => string;
  testId: string;
}

function Section({ space, title, empty, conversations, nameOf, testId }: SectionProps) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-2">
      {/* Rechts neben der Überschrift ist Platz für das Anlegen und Stöbern. */}
      <div className="flex min-h-6 items-center px-3">
        <h2 id={titleId} className="text-caption text-muted">
          {title}
        </h2>
      </div>
      {conversations.length === 0 ? (
        <p className="px-3 text-caption text-muted" data-testid={`${testId}-empty`}>
          {empty}
        </p>
      ) : (
        <ul className="flex gap-1 overflow-x-auto md:flex-col md:overflow-x-visible" data-testid={testId}>
          {conversations.map((conversation) => (
            <li key={conversation.id} className="min-w-0 shrink-0 md:shrink">
              <ConversationLink space={space} conversation={conversation} name={nameOf(conversation)} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// Die eigenen Konversationen des Space in der Seitenleiste: Channels und Direktnachrichten, je nach Namen.
export function ConversationNav({ space }: { space: Space }) {
  const messages = useMessages();
  const locale = useLocale();
  const { data } = useSuspenseQuery(conversationQueries.list(space.id));
  const nameOf = useConversationName(space);
  const sections = conversationSections(data.items, nameOf, locale);
  return (
    <div className="flex flex-col gap-4" data-testid="conversation-nav">
      <Section
        space={space}
        title={messages.sidebar.channels}
        empty={messages.sidebar.noChannels}
        conversations={sections.channels}
        nameOf={nameOf}
        testId="channel-list"
      />
      <Section
        space={space}
        title={messages.sidebar.directs}
        empty={messages.sidebar.noDirects}
        conversations={sections.directs}
        nameOf={nameOf}
        testId="direct-list"
      />
    </div>
  );
}
