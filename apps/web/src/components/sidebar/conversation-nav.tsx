import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { CheckCheck, Ellipsis, FolderPlus, Plus, TextAlignJustifyStart } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { CreateChannelDialog } from "@/components/channel/create-channel-dialog";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { useMarkRead } from "@/components/conversation/use-mark-read";
import { NewDirectDialog } from "@/components/direct/new-direct-dialog";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SECTION_UNREAD_SETTLE_MS } from "@/constants/chat";
import { LIMITS } from "@/constants/limits";
import { groupConversations, groupOf } from "@/lib/channel-groups";
import { conversationSections, hasUnread, isChannel, mentionTotal, unreadTotal } from "@/lib/conversations";
import { can, seesWholeSpace } from "@/lib/permissions";
import { conversationQueries } from "@/lib/queries/conversations";
import { useLasting } from "@/lib/use-lasting";
import { cn } from "@/lib/utils";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelGroupForm } from "./channel-group-form";
import { ChannelGroupSection } from "./channel-group-section";
import { ConversationLink } from "./conversation-link";
import { SidebarCounters } from "./sidebar-counters";
import { SidebarFailure } from "./sidebar-failure";
import { SidebarHeading } from "./sidebar-heading";
import { SIDEBAR_LINK } from "./sidebar-link";
import { useChannelGroups } from "./use-channel-groups";
import { type ConversationDrop, useConversationDrop } from "./use-conversation-drop";

interface SectionProps {
  space: Space;
  title: string;
  // Below the heading while there is nothing in it; without it, the section only stands while there is something.
  empty?: ReactNode;
  conversations: Conversation[];
  nameOf: (conversation: Conversation) => string;
  testId: string;
  // null: it cannot be collapsed here, and stays open (ChannelGroups.sections).
  collapsed: boolean | null;
  onToggle: () => void;
  // Right of the heading: creating.
  action?: ReactNode;
  // Below the list: the way to whatever is not in it.
  children?: ReactNode;
  // What is dragged out of a group goes back in here; nothing goes into "Favorites" that way.
  drop?: ConversationDrop;
  // Where focus goes from the question about marking as read if the whole section has gone meanwhile.
  fallbackFocus: () => HTMLElement | null;
}

// "Favorites", "Channels" or "Direct messages": a heading like a channel group's, which collapses the section like a
// group and then sums up what waits in it (specification 3.24), and the list right below it. A menu to mark it as read
// stands there while something in it stays unread.
function Section({
  space,
  title,
  empty = null,
  conversations,
  nameOf,
  testId,
  collapsed,
  onToggle,
  action,
  children,
  drop,
  fallbackFocus,
}: SectionProps) {
  const messages = useMessages();
  const markRead = useMarkRead(space);
  // Not with every message the person reads as it comes.
  const unread = useLasting(hasUnread(conversations), SECTION_UNREAD_SETTLE_MS);
  const area = useRef<HTMLElement>(null);
  const titleId = useId();
  const listId = useId();
  // As with a group: the list fades in only once the person has opened it here (ChannelGroupSection).
  const [toggled, setToggled] = useState(false);
  const closed = collapsed === true;
  // Its counters do not pop while one of its conversations is open, as a group's (ChannelGroupSection).
  const reading = useParams({
    strict: false,
    select: (params) => conversations.some((conversation) => conversation.id === params.conversationId),
  });
  return (
    <section
      ref={area}
      aria-labelledby={titleId}
      className="flex min-w-0 flex-col rounded-surface transition-colors data-[dropping=true]:bg-surface-glass"
      data-testid={`${testId}-section`}
      data-collapsed={closed}
      data-dropping={drop !== undefined && drop.insertion !== null}
      {...drop?.handlers}
    >
      <SidebarHeading
        id={titleId}
        name={title}
        listId={listId}
        collapsed={closed}
        {...(collapsed === null
          ? {}
          : {
              onToggle: () => {
                setToggled(true);
                onToggle();
              },
            })}
        toggleTestId={`${testId}-toggle`}
        nameTestId={`${testId}-title`}
      >
        {closed && (
          <SidebarCounters
            counts={{ unread: unreadTotal(conversations), mentions: mentionTotal(conversations) }}
            pop={!reading}
            testIds={{ unread: `${testId}-unread`, mentions: `${testId}-mentions` }}
            className="gap-1"
          />
        )}
        <div className="flex items-center">
          {/* First, so that the buttons to create something stay where they are as it comes and goes. */}
          {unread && (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label={messages.sidebar.sectionActions({ name: title })}
                className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "text-muted hover:text-foreground")}
                data-testid={`${testId}-menu`}
              >
                <Ellipsis aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" data-testid={`${testId}-menu-content`}>
                <DropdownMenuItem
                  // The button of the menu goes if the section is read elsewhere while the question is open.
                  onSelect={() => void markRead.section(title, conversations, () => area.current ?? fallbackFocus())}
                  data-testid={`${testId}-mark-read`}
                >
                  <CheckCheck aria-hidden="true" />
                  {messages.markRead.item}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {action}
        </div>
      </SidebarHeading>
      {/* Collapsing, as a group's (DESIGN.md, Focus and motion). */}
      <div
        id={listId}
        className={cn(
          "flex flex-col transition-[opacity,translate,display] transition-discrete duration-(--dur-2) ease-out",
          toggled && "starting:-translate-y-1 starting:opacity-0",
          closed && "hidden -translate-y-1 opacity-0",
        )}
        data-testid={`${testId}-content`}
      >
        {conversations.length === 0 ? (
          empty
        ) : (
          <ul className="flex flex-col" data-testid={testId}>
            {conversations.map((conversation) => (
              <li key={conversation.id} className="min-w-0">
                <ConversationLink space={space} conversation={conversation} name={nameOf(conversation)} />
              </li>
            ))}
          </ul>
        )}
        {children}
      </div>
    </section>
  );
}

interface EmptyProps {
  text: string;
  testId: string;
  // Whether what would stand here is among the favorites.
  starred: boolean;
  children?: ReactNode;
}

// What an empty section says, and what it offers to do about it.
function Empty({ text, testId, starred, children }: EmptyProps) {
  return (
    <div className="flex flex-col items-start gap-2 px-2 pt-1 pb-2">
      <p className="text-caption text-muted" data-testid={testId} data-starred={starred}>
        {text}
      </p>
      {children}
    </div>
  );
}

// The person's own conversations of the Space in the sidebar: their favorites, their channel groups in the person's
// order, then the channels and the direct messages in none; everything outside a group by name. A favorite stands only
// among the favorites; the group or section it comes from says so once nothing else is left there. New ones are created
// from here, and browsing starts here.
export function ConversationNav({ space }: { space: Space }) {
  const messages = useMessages();
  const locale = useLocale();
  const { data } = useSuspenseQuery(conversationQueries.list(space.id));
  const nameOf = useConversationName(space);
  const sections = conversationSections(data.items, nameOf, locale);
  const groupActions = useChannelGroups(space);
  const groups = groupActions.groups ?? [];
  const grouped = groupConversations(groups, sections);
  const starred = {
    channels: sections.favorites.some(isChannel),
    directs: sections.favorites.some((conversation) => !isChannel(conversation)),
  };
  const [dialog, setDialog] = useState<"channel" | "direct" | null>(null);
  const [creating, setCreating] = useState(false);
  const nav = useRef<HTMLDivElement>(null);
  const newGroup = useRef<HTMLButtonElement>(null);
  // Dropped back into its section, a conversation leaves its group; there they stand by name.
  const ungroup = (conversationId: string) => {
    const from = groupOf(groups, conversationId);
    if (from !== null) {
      groupActions.release(conversationId, from.id);
    }
  };
  const channelDrop = useConversationDrop("channels", [], ungroup);
  const directDrop = useConversationDrop("directs", [], ungroup);
  const close = (open: boolean) => {
    if (!open) {
      setDialog(null);
    }
  };
  const full = groups.length >= LIMITS.channelGroupsPerMember;
  const mayCreateChannel = can(space, "channels.create");
  if (groupActions.loading) {
    // The conversations wait for their groups instead of jumping into them; the lines stay as they were (SpaceSidebar).
    return <LoadingLines label={messages.loading} testId="channel-groups-pending" rows={4} avatar="sm" lines={1} />;
  }
  return (
    <div ref={nav} data-testid="conversation-nav">
      {/* Whatever has focus may go: a deleted group, the error on retrying. Focus then stays at its place. */}
      <FocusKeeper className="gap-4">
        {groupActions.failed && (
          <SidebarFailure
            text={messages.sidebar.groups.loadFailed}
            onRetry={groupActions.retry}
            testId="channel-groups-error"
            retryTestId="channel-groups-retry"
          />
        )}
        {sections.favorites.length > 0 && (
          <Section
            space={space}
            title={messages.favorites.title}
            conversations={sections.favorites}
            nameOf={nameOf}
            testId="favorite-list"
            fallbackFocus={() => nav.current}
            collapsed={groupActions.sections.favorites}
            onToggle={() => groupActions.toggleSection("favorites")}
          />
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
            conversations={[...sections.channels, ...sections.directs]}
            starred={sections.favorites}
            fallbackFocus={() => nav.current}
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
          empty={
            starred.channels || sections.channels.length > 0 ? (
              <Empty
                text={
                  starred.channels ? messages.favorites.elsewhere.channels : messages.sidebar.groups.allChannelsGrouped
                }
                testId="channel-list-empty"
                starred={starred.channels}
              />
            ) : (
              <Empty text={messages.sidebar.noChannels} testId="channel-list-empty" starred={false}>
                {mayCreateChannel && (
                  <Button
                    // On `surface`, as in the designs: it stands on the sidebar's glass.
                    variant="outline"
                    size="sm"
                    className="bg-surface"
                    onClick={() => setDialog("channel")}
                    data-testid="channel-list-create"
                  >
                    <Plus aria-hidden="true" />
                    {messages.sidebar.createChannel}
                  </Button>
                )}
              </Empty>
            )
          }
          conversations={grouped.channels}
          nameOf={nameOf}
          testId="channel-list"
          fallbackFocus={() => nav.current}
          collapsed={groupActions.sections.channels}
          onToggle={() => groupActions.toggleSection("channels")}
          drop={channelDrop}
          action={
            <>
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
              {mayCreateChannel && (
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
            </>
          }
        >
          {/* A guest has no channels to browse: they belong to what somebody put them into (3.3). */}
          {seesWholeSpace(space.membership.role) && (
            <Link
              to="/s/$slug/channels"
              params={{ slug: space.slug }}
              className={SIDEBAR_LINK}
              data-testid="nav-channels"
            >
              <TextAlignJustifyStart aria-hidden="true" />
              {messages.sidebar.browseChannels}
            </Link>
          )}
        </Section>
        <Section
          space={space}
          title={messages.sidebar.directs}
          empty={
            <Empty
              text={
                starred.directs
                  ? messages.favorites.elsewhere.directs
                  : sections.directs.length > 0
                    ? messages.sidebar.groups.allDirectsGrouped
                    : messages.sidebar.noDirects
              }
              testId="direct-list-empty"
              starred={starred.directs}
            />
          }
          conversations={grouped.directs}
          nameOf={nameOf}
          testId="direct-list"
          fallbackFocus={() => nav.current}
          collapsed={groupActions.sections.directs}
          onToggle={() => groupActions.toggleSection("directs")}
          drop={directDrop}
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
