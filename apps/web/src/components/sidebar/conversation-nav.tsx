import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Compass, Plus } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { CreateChannelDialog } from "@/components/channel/create-channel-dialog";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { NewDirectDialog } from "@/components/direct/new-direct-dialog";
import { Button } from "@/components/ui/button";
import { conversationSections } from "@/lib/conversations";
import { canCreateChannel, seesWholeSpace } from "@/lib/permissions";
import { conversationQueries } from "@/lib/queries/conversations";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ConversationLink } from "./conversation-link";
import { SIDEBAR_LINK } from "./sidebar-link";
import { useConversationHotkeys } from "./use-conversation-hotkeys";

interface SectionProps {
  space: Space;
  title: string;
  empty: string;
  conversations: Conversation[];
  nameOf: (conversation: Conversation) => string;
  testId: string;
  // Right of the heading: creating.
  action?: ReactNode;
  // Below the list: the way to whatever is not in it.
  children?: ReactNode;
}

function Section({ space, title, empty, conversations, nameOf, testId, action, children }: SectionProps) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-h-8 items-center justify-between gap-2 pl-3">
        <h2 id={titleId} className="text-caption text-muted">
          {title}
        </h2>
        {action}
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
      {children}
    </section>
  );
}

// The person's own conversations of the Space in the sidebar: channels and direct messages, each by name. New ones are
// created from here, and browsing starts here; a guest has no channels to browse.
export function ConversationNav({ space }: { space: Space }) {
  const messages = useMessages();
  const locale = useLocale();
  const { data } = useSuspenseQuery(conversationQueries.list(space.id));
  const nameOf = useConversationName(space);
  const sections = conversationSections(data.items, nameOf, locale);
  useConversationHotkeys(space, [...sections.channels, ...sections.directs]);
  const [dialog, setDialog] = useState<"channel" | "direct" | null>(null);
  const nav = useRef<HTMLDivElement>(null);
  const close = (open: boolean) => {
    if (!open) {
      setDialog(null);
    }
  };
  return (
    <div ref={nav} className="flex flex-col gap-4" data-testid="conversation-nav">
      <Section
        space={space}
        title={messages.sidebar.channels}
        empty={messages.sidebar.noChannels}
        conversations={sections.channels}
        nameOf={nameOf}
        testId="channel-list"
        action={
          canCreateChannel(space.membership.role, space.settings) && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={messages.sidebar.createChannel}
              title={messages.sidebar.createChannel}
              className="text-muted hover:text-foreground"
              onClick={() => setDialog("channel")}
              data-testid="create-channel"
            >
              <Plus aria-hidden="true" />
            </Button>
          )
        }
      >
        {seesWholeSpace(space.membership.role) && (
          <Link
            to="/s/$slug/channels"
            params={{ slug: space.slug }}
            className={SIDEBAR_LINK}
            data-testid="nav-channels"
          >
            <Compass aria-hidden="true" />
            {messages.sidebar.browseChannels}
          </Link>
        )}
      </Section>
      <Section
        space={space}
        title={messages.sidebar.directs}
        empty={messages.sidebar.noDirects}
        conversations={sections.directs}
        nameOf={nameOf}
        testId="direct-list"
        action={
          <Button
            variant="ghost"
            size="icon"
            aria-label={messages.sidebar.newDirect}
            title={messages.sidebar.newDirect}
            className="text-muted hover:text-foreground"
            onClick={() => setDialog("direct")}
            data-testid="new-direct"
          >
            <Plus aria-hidden="true" />
          </Button>
        }
      />
      <CreateChannelDialog
        space={space}
        open={dialog === "channel"}
        onOpenChange={close}
        fallbackFocus={() => nav.current}
      />
      <NewDirectDialog space={space} open={dialog === "direct"} onOpenChange={close} />
    </div>
  );
}
