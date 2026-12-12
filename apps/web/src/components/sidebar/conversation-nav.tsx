import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Compass, FolderPlus, Plus, TriangleAlert } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { CreateChannelDialog } from "@/components/channel/create-channel-dialog";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { NewDirectDialog } from "@/components/direct/new-direct-dialog";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { groupChannels, groupOf } from "@/lib/channel-groups";
import { conversationSections } from "@/lib/conversations";
import { canCreateChannel } from "@/lib/permissions";
import { conversationQueries } from "@/lib/queries/conversations";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelGroupForm } from "./channel-group-form";
import { ChannelGroupSection } from "./channel-group-section";
import { ConversationLink } from "./conversation-link";
import { SIDEBAR_LINK } from "./sidebar-link";
import { type ChannelDrop, useChannelDrop } from "./use-channel-drop";
import { useChannelGroups } from "./use-channel-groups";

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
  // Channels can be dragged out of here into a group, and back in.
  drop?: ChannelDrop;
}

function Section({ space, title, empty, conversations, nameOf, testId, action, children, drop }: SectionProps) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="flex min-w-0 flex-col gap-2 rounded-surface transition-colors data-[dropping=true]:bg-surface-glass"
      data-dropping={drop !== undefined && drop.insertion !== null}
      {...drop?.handlers}
    >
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
        <ul className="flex flex-col" data-testid={testId}>
          {conversations.map((conversation) => (
            <li key={conversation.id} className="min-w-0">
              <ConversationLink
                space={space}
                conversation={conversation}
                name={nameOf(conversation)}
                draggable={drop !== undefined}
              />
            </li>
          ))}
        </ul>
      )}
      {children}
    </section>
  );
}

// The person's own conversations of the Space in the sidebar: their channel groups, the channels in none and the
// direct messages, each by name or in the person's order. New ones are created from here, and browsing starts here.
export function ConversationNav({ space }: { space: Space }) {
  const messages = useMessages();
  const locale = useLocale();
  const { data } = useSuspenseQuery(conversationQueries.list(space.id));
  const nameOf = useConversationName(space);
  const sections = conversationSections(data.items, nameOf, locale);
  const groupActions = useChannelGroups(space);
  const groups = groupActions.groups ?? [];
  const grouped = groupChannels(groups, sections.channels);
  const [dialog, setDialog] = useState<"channel" | "direct" | null>(null);
  const [creating, setCreating] = useState(false);
  const nav = useRef<HTMLDivElement>(null);
  const newGroup = useRef<HTMLButtonElement>(null);
  // Dropped back into "Channels", a channel leaves its group; there the channels stand by name.
  const ungroup = useChannelDrop([], (conversationId) => {
    const from = groupOf(groups, conversationId);
    if (from !== null) {
      groupActions.release(conversationId, from.id);
    }
  });
  const close = (open: boolean) => {
    if (!open) {
      setDialog(null);
    }
  };
  const full = groups.length >= LIMITS.channelGroupsPerMember;
  if (groupActions.loading) {
    // The channels wait for their groups instead of jumping into them; the lines stay as they were (SpaceSidebar).
    return <LoadingLines label={messages.loading} testId="channel-groups-pending" rows={4} avatar="sm" lines={1} />;
  }
  return (
    <div ref={nav} data-testid="conversation-nav">
      {/* Whatever has focus may go: a deleted group, the error on retrying. Focus then stays at its place. */}
      <FocusKeeper className="gap-4">
        {groupActions.failed && (
          <div role="alert" className="flex flex-col items-start gap-2 px-2" data-testid="channel-groups-error">
            <p className="flex items-center gap-2 text-caption text-muted">
              <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" />
              {messages.sidebar.groups.loadFailed}
            </p>
            <Button variant="secondary" size="sm" onClick={groupActions.retry} data-testid="channel-groups-retry">
              {messages.errorView.retry}
            </Button>
          </div>
        )}
        {grouped.groups.map((view, index) => (
          <ChannelGroupSection
            key={view.group.id}
            space={space}
            view={view}
            index={index}
            count={grouped.groups.length}
            actions={groupActions}
            nameOf={nameOf}
          />
        ))}
        {creating && (
          <ChannelGroupForm
            submitLabel={messages.sidebar.groups.create}
            onSubmit={(name) => groupActions.create(name)}
            onClose={() => {
              setCreating(false);
              newGroup.current?.focus();
            }}
            testId="channel-group-create"
          />
        )}
        <Section
          space={space}
          title={messages.sidebar.channels}
          empty={sections.channels.length > 0 ? messages.sidebar.groups.allGrouped : messages.sidebar.noChannels}
          conversations={grouped.channels}
          nameOf={nameOf}
          testId="channel-list"
          drop={ungroup}
          action={
            <div className="flex items-center">
              {/* Groups belong to the person: everybody can make them, up to the limit. */}
              {groupActions.groups !== null && (
                <Button
                  ref={newGroup}
                  variant="ghost"
                  size="icon"
                  aria-label={messages.sidebar.newGroup}
                  title={messages.sidebar.newGroup}
                  disabled={full}
                  aria-expanded={creating}
                  className="text-muted hover:text-foreground"
                  onClick={() => setCreating(true)}
                  data-testid="create-channel-group"
                >
                  <FolderPlus aria-hidden="true" />
                </Button>
              )}
              {canCreateChannel(space.membership.role, space.settings) && (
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
              )}
            </div>
          }
        >
          <Link
            to="/s/$slug/channels"
            params={{ slug: space.slug }}
            className={SIDEBAR_LINK}
            data-testid="nav-channels"
          >
            <Compass aria-hidden="true" />
            {messages.sidebar.browseChannels}
          </Link>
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
      </FocusKeeper>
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
