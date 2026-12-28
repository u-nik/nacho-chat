import { useParams } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, CheckCheck, Ellipsis, PenLine, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { useMarkRead } from "@/components/conversation/use-mark-read";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { alert } from "@/lib/alertdialog";
import { dropMark, type GroupView, placeInGroup } from "@/lib/channel-groups";
import { hasUnread } from "@/lib/conversations";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelGroupForm } from "./channel-group-form";
import { ConversationLink } from "./conversation-link";
import { SidebarCounters } from "./sidebar-counters";
import { SidebarHeading } from "./sidebar-heading";
import { DROP_MARK, useChannelDrop } from "./use-channel-drop";
import type { ChannelGroups } from "./use-channel-groups";

// A group's actions are hidden with a mouse until the header is hovered, has keyboard focus or one of its menus is open;
// then they take the place of the counters. Without a mouse they always show, the counters before them (DESIGN.md,
// Spacing and sizes).
const ACTIONS_SHOWN =
  "pointer-fine:group-hover/header:opacity-100 pointer-fine:group-has-focus-visible/header:opacity-100 pointer-fine:group-has-[[data-state=open]]/header:opacity-100";
const COUNTERS_HIDDEN =
  "pointer-fine:group-hover/header:opacity-0 pointer-fine:group-has-focus-visible/header:opacity-0 pointer-fine:group-has-[[data-state=open]]/header:opacity-0";
const ACTION = cn(buttonVariants({ variant: "ghost", size: "icon" }), "shrink-0 text-muted hover:text-foreground");

interface ChannelGroupSectionProps {
  space: Space;
  view: GroupView;
  index: number;
  count: number;
  actions: ChannelGroups;
  nameOf: (conversation: Conversation) => string;
  // The person's channels, by name: the "+" offers those that are not in this group.
  channels: readonly Conversation[];
  // Those that "Favorites" shows instead. They keep their place in the group, and the "+" does not offer them: added
  // here they would still not show here.
  starred: readonly Conversation[];
  // Where focus goes if the group is deleted elsewhere while the question whether to mark it as read is open.
  fallbackFocus: () => HTMLElement | null;
}

// One of the person's channel groups in the sidebar (specification 3.24): its header collapses and expands it, and when
// collapsed sums up its channels' unread messages and mentions; its actions ("+" and "…") show on hover or focus, and
// always on a touch screen. Channels dragged onto it go in where the line in `accent` shows.
export function ChannelGroupSection({
  space,
  view,
  index,
  count,
  actions,
  nameOf,
  channels: own,
  starred,
  fallbackFocus,
}: ChannelGroupSectionProps) {
  const messages = useMessages();
  const groupTexts = messages.sidebar.groups;
  const markRead = useMarkRead(space);
  const { group, channels, unread, mentions } = view;
  const titleId = useId();
  const listId = useId();
  const [renaming, setRenaming] = useState(false);
  // Whether the person has collapsed or expanded the group here: only then does the list fade in as it opens
  // (`starting:`), not already when the sidebar first shows an open group. Closing fades out whenever it happens.
  const [toggled, setToggled] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const handsOverFocus = useRef(false);
  const movedByMenu = useRef(false);
  const shownAt = useRef(index);
  const wasRenaming = useRef(false);
  const ids = channels.map((channel) => channel.id);
  const drop = useChannelDrop(ids, (conversationId, position) =>
    actions.place(conversationId, group.id, placeInGroup(group, ids, conversationId, position)),
  );
  const collapsed = group.collapsed;
  // Not while one of its channels is open, for the same reason as there (ConversationLink).
  const reading = useParams({
    strict: false,
    select: (params) => params.conversationId !== undefined && ids.includes(params.conversationId),
  });
  const addable = own.filter((channel) => !ids.includes(channel.id));
  const holds = (channel: Conversation) => group.conversationIds.includes(channel.id);
  useEffect(() => {
    // Leaving the form, focus goes back to the group's header.
    if (!renaming && wasRenaming.current) {
      toggle.current?.focus();
    }
    wasRenaming.current = renaming;
  }, [renaming]);
  useEffect(() => {
    // Moving down moves the section in the document, which takes focus from its menu's button: once the group stands
    // at its new place, focus goes back there.
    if (shownAt.current !== index && movedByMenu.current) {
      movedByMenu.current = false;
      menuButton.current?.focus();
    }
    shownAt.current = index;
  }, [index]);
  const confirmDelete = async () => {
    const confirm = groupTexts.deleteConfirm;
    const confirmed = await alert({
      title: confirm.title(group.name),
      description: confirm.text,
      confirm: confirm.confirm,
      tone: "danger",
    });
    // The section goes at once; the sidebar keeps focus at the same place (FocusKeeper in ConversationNav).
    if (confirmed) {
      actions.remove(group);
    }
  };

  return (
    <section
      // While renaming, the heading gives way to the form: the section keeps the group's name.
      aria-labelledby={renaming ? undefined : titleId}
      aria-label={renaming ? group.name : undefined}
      className="flex min-w-0 flex-col rounded-surface transition-colors data-[dropping=true]:bg-surface-glass"
      data-testid="channel-group"
      data-group-id={group.id}
      data-name={group.name}
      data-collapsed={collapsed}
      data-dropping={drop.insertion !== null}
      {...drop.handlers}
    >
      {renaming ? (
        <ChannelGroupForm
          initial={group.name}
          submitLabel={groupTexts.save}
          onSubmit={(name) => (name === group.name ? Promise.resolve({ saved: true }) : actions.rename(group, name))}
          onClose={() => setRenaming(false)}
          testId="channel-group-rename"
        />
      ) : (
        <SidebarHeading
          id={titleId}
          name={group.name}
          listId={listId}
          collapsed={collapsed}
          onToggle={() => {
            setToggled(true);
            actions.toggle(group);
          }}
          toggleRef={toggle}
          toggleTestId="channel-group-toggle"
          nameTestId="channel-group-name"
        >
          {/* With a mouse, counters and actions share one place at the right edge: the counters line up with those
            of the entries below (pr-2), and the actions take their place when wanted. */}
          <div className="grid shrink-0 grid-flow-col items-center gap-1 pointer-fine:justify-items-end">
            {/* Collapsed, the group sums up what waits in its channels, by the rules of the Space rail. */}
            {collapsed && (
              <SidebarCounters
                counts={{ unread, mentions }}
                pop={!reading}
                testIds={{ unread: "channel-group-unread", mentions: "channel-group-mentions" }}
                className={cn(
                  "gap-1 transition-opacity pointer-fine:col-start-1 pointer-fine:row-start-1 pointer-fine:pr-2",
                  COUNTERS_HIDDEN,
                )}
              />
            )}
            <div
              className={cn(
                "flex items-center transition-opacity pointer-fine:col-start-1 pointer-fine:row-start-1 pointer-fine:opacity-0",
                ACTIONS_SHOWN,
              )}
            >
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label={groupTexts.addChannel(group.name)}
                  title={groupTexts.addChannel(group.name)}
                  className={ACTION}
                  data-testid="channel-group-add"
                >
                  <Plus aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  aria-label={groupTexts.addChannel(group.name)}
                  className="max-w-xs"
                  data-testid="channel-group-add-content"
                >
                  {addable.length === 0 ? (
                    <DropdownMenuItem disabled data-testid="channel-group-add-none">
                      {starred.every(holds) ? groupTexts.nothingToAdd : messages.favorites.elsewhere.toAdd}
                    </DropdownMenuItem>
                  ) : (
                    addable.map((channel) => (
                      <DropdownMenuItem
                        key={channel.id}
                        // At the group's end, as when dragged below its last channel.
                        onSelect={() => actions.place(channel.id, group.id)}
                        data-testid="channel-group-add-item"
                        data-conversation-id={channel.id}
                        data-name={nameOf(channel)}
                      >
                        <ConversationIcon kind={channel.kind} />
                        <span className="truncate">{nameOf(channel)}</span>
                      </DropdownMenuItem>
                    ))
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu>
                <DropdownMenuTrigger
                  ref={menuButton}
                  aria-label={groupTexts.actions(group.name)}
                  className={ACTION}
                  data-testid="channel-group-menu"
                >
                  <Ellipsis aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  onCloseAutoFocus={(event) => {
                    // Renaming takes focus to the field that takes the header's place.
                    if (handsOverFocus.current) {
                      handsOverFocus.current = false;
                      event.preventDefault();
                    }
                  }}
                  data-testid="channel-group-menu-content"
                >
                  {hasUnread(channels) && (
                    <>
                      <DropdownMenuItem
                        onSelect={() => void markRead.section(group.name, channels, fallbackFocus)}
                        data-testid="channel-group-mark-read"
                      >
                        <CheckCheck aria-hidden="true" />
                        {messages.markRead.item}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  <DropdownMenuItem
                    onSelect={() => {
                      handsOverFocus.current = true;
                      setRenaming(true);
                    }}
                    data-testid="channel-group-rename-item"
                  >
                    <PenLine aria-hidden="true" />
                    {groupTexts.rename}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={index === 0}
                    onSelect={() => {
                      movedByMenu.current = true;
                      actions.move(group, index - 1);
                    }}
                    data-testid="channel-group-move-up"
                  >
                    <ArrowUp aria-hidden="true" />
                    {groupTexts.moveUp}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={index === count - 1}
                    onSelect={() => {
                      movedByMenu.current = true;
                      actions.move(group, index + 1);
                    }}
                    data-testid="channel-group-move-down"
                  >
                    <ArrowDown aria-hidden="true" />
                    {groupTexts.moveDown}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="danger"
                    onSelect={() => void confirmDelete()}
                    data-testid="channel-group-delete"
                  >
                    <Trash2 aria-hidden="true" />
                    {groupTexts.delete}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </SidebarHeading>
      )}
      {/* Collapsing, the entries fade out and move up 4 px; the list below closes up once they are gone, without its
        height moving (DESIGN.md, Focus and motion). */}
      <div
        id={listId}
        className={cn(
          "transition-[opacity,translate,display] transition-discrete duration-(--dur-2) ease-out",
          toggled && "starting:-translate-y-1 starting:opacity-0",
          collapsed && "hidden -translate-y-1 opacity-0",
        )}
        data-testid="channel-group-content"
      >
        {channels.length === 0 ? (
          <p
            className={cn(
              "mx-2 mt-1 rounded-control border border-dashed border-control px-3 py-2 text-caption text-muted",
              drop.insertion !== null && DROP_MARK,
            )}
            data-drop={drop.insertion === null ? undefined : "before"}
            data-testid="channel-group-empty"
            data-starred={starred.some(holds)}
          >
            {starred.some(holds) ? messages.favorites.elsewhere.group : groupTexts.empty}
          </p>
        ) : (
          <ul className="flex flex-col" data-testid="channel-group-list">
            {channels.map((channel, position) => (
              <li
                key={channel.id}
                className={cn("min-w-0", DROP_MARK)}
                data-drop-index={position}
                data-drop={dropMark(drop.insertion, position, channels.length)}
              >
                <ConversationLink space={space} conversation={channel} name={nameOf(channel)} draggable />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
