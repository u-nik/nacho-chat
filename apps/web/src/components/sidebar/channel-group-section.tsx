import { useParams } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, ChevronRight, Ellipsis, PenLine, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { usePop } from "@/components/ui/use-pop";
import { alert } from "@/lib/alertdialog";
import { dropMark, type GroupView } from "@/lib/channel-groups";
import { unreadBadge } from "@/lib/conversations";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelGroupForm } from "./channel-group-form";
import { ConversationLink } from "./conversation-link";
import { DROP_MARK, useChannelDrop } from "./use-channel-drop";
import type { ChannelGroups } from "./use-channel-groups";

interface ChannelGroupSectionProps {
  space: Space;
  view: GroupView;
  index: number;
  count: number;
  actions: ChannelGroups;
  nameOf: (conversation: Conversation) => string;
}

// One of the person's channel groups in the sidebar (specification 3.24): its header collapses and expands it, and when
// collapsed sums up its channels' unread messages and mentions; its actions show on hover or focus, and always on a
// touch screen. Channels dragged onto it go in where the line in `accent` shows.
export function ChannelGroupSection({ space, view, index, count, actions, nameOf }: ChannelGroupSectionProps) {
  const texts = useMessages().sidebar;
  const groupTexts = texts.groups;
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
  const drop = useChannelDrop(ids, (conversationId, position) => actions.place(conversationId, group.id, position));
  const collapsed = group.collapsed;
  // Not while one of its channels is open, for the same reason as there (ConversationLink).
  const reading = useParams({
    strict: false,
    select: (params) => params.conversationId !== undefined && ids.includes(params.conversationId),
  });
  const mentionPop = usePop(unreadBadge(collapsed ? mentions : 0), !reading);
  const unreadPop = usePop(unreadBadge(collapsed ? unread : 0), !reading);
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
      className="flex min-w-0 flex-col gap-1 rounded-surface transition-colors data-[dropping=true]:bg-surface-glass"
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
        <div className="group/header flex min-h-8 min-w-0 items-center gap-1">
          <h2 id={titleId} className="flex min-w-0 flex-1">
            <button
              ref={toggle}
              type="button"
              aria-expanded={!collapsed}
              aria-controls={listId}
              className="group/toggle flex min-h-8 min-w-0 flex-1 items-center gap-1 rounded-control px-1 text-caption text-muted transition-colors hover:text-foreground pointer-coarse:min-h-touch"
              onClick={() => {
                setToggled(true);
                actions.toggle(group);
              }}
              data-testid="channel-group-toggle"
            >
              {/* It points down while the group is open, and turns as it collapses (DESIGN.md, Focus and motion). */}
              <ChevronRight
                aria-hidden="true"
                className="size-4 shrink-0 transition-transform duration-(--dur-2) ease-out group-aria-expanded/toggle:rotate-90"
              />
              <span className="truncate" data-testid="channel-group-name">
                {group.name}
              </span>
            </button>
          </h2>
          {/* Collapsed, the group sums up what waits in its channels, by the rules of the Space rail. */}
          {collapsed && mentions > 0 && (
            <>
              <Badge
                key={mentionPop}
                aria-hidden="true"
                variant="mention"
                className={cn(mentionPop > 0 && "animate-pop")}
                data-testid="channel-group-mentions"
              >
                @{unreadBadge(mentions)}
              </Badge>
              <span className="sr-only">{texts.mentions(mentions)}</span>
            </>
          )}
          {collapsed && unread > 0 && (
            <>
              <Badge
                key={unreadPop}
                aria-hidden="true"
                variant="count"
                className={cn(unreadPop > 0 && "animate-pop")}
                data-testid="channel-group-unread"
              >
                {unreadBadge(unread)}
              </Badge>
              <span className="sr-only">{texts.unread(unread)}</span>
            </>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger
              ref={menuButton}
              aria-label={groupTexts.actions(group.name)}
              className={cn(
                buttonVariants({ variant: "ghost", size: "icon" }),
                "shrink-0 text-muted opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/header:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100",
              )}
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
            className={cn("px-3 py-2 text-caption text-muted", drop.insertion !== null && DROP_MARK)}
            data-drop={drop.insertion === null ? undefined : "before"}
            data-testid="channel-group-empty"
          >
            {groupTexts.empty}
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
