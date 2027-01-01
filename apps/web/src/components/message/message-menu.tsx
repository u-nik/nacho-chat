import {
  AlarmClock,
  Bookmark,
  BookmarkX,
  CircleDot,
  Copy,
  Ellipsis,
  Eye,
  Forward,
  History,
  Link,
  MessageSquare,
  PenLine,
  Pin,
  PinOff,
  Smile,
  SmilePlus,
  Trash2,
} from "lucide-react";
import { Fragment, type RefObject, useId, useRef, useState } from "react";
import { ReminderMenuItems } from "@/components/saved/reminder-menu-items";
import type { ReminderHandlers } from "@/components/saved/use-reminder-choices";
import { buttonVariants } from "@/components/ui/button";
import { DialogTrigger } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { canForward, said } from "@/lib/forwarding";
import { pinOf } from "@/lib/pins";
import { isSelfDeleting } from "@/lib/self-deleting";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Message, SavedMessageMark } from "@/types";
import { type MenuEntry, MessageMenuList } from "./message-menu-list";
import type { MessageActionHandlers } from "./use-message-actions";

interface MessageMenuProps {
  message: Message;
  // The displayed name, for the button's label.
  author: string;
  canEdit: boolean;
  canDelete: boolean;
  // In an archived channel a thread can be read but not continued, and pins stay as they are; so it is for whoever may
  // not reply or post where only certain people may.
  canReply: boolean;
  canPin: boolean;
  // The message is one's own: where the actions name who has seen it (`showSeen`), the menu offers that.
  own: boolean;
  // The person's own message that was edited, in an archived channel too.
  hasVersions: boolean;
  // The person's entry for the message among what they saved; null if they have not saved it.
  mark: SavedMessageMark | null;
  handlers: MessageActionHandlers;
  triggerRef: RefObject<HTMLButtonElement | null>;
  // Opened by a long press on the message as well.
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Opens the emoji picker for a reaction; null where the row's own button does that.
  onReact: (() => void) | null;
  // Offers copying the text: on a touch screen, holding the message opens this menu instead of selecting.
  canCopyText: boolean;
  // In the narrow layout the menu rises from the bottom as a sheet instead of dropping down from its button.
  sheet: boolean;
}

const TRIGGER = cn(buttonVariants({ variant: "ghost", size: "icon" }), "text-muted hover:text-foreground");

// The menu on a message; it sits in the toolbar of its row.
export function MessageMenu({
  message,
  author,
  canEdit,
  canDelete,
  canReply,
  canPin,
  own,
  hasVersions,
  mark,
  handlers,
  triggerRef,
  open,
  onOpenChange,
  onReact,
  canCopyText,
  sheet,
}: MessageMenuProps) {
  const messages = useMessages();
  const texts = messages.message;
  const { markUnread, openThread, saved, showSeen } = handlers;
  const handsOverFocus = useRef(false);
  // The sheet names its button, so that a dialog opened from it returns focus there (focusOrigin).
  const triggerId = useId();
  const pinned = pinOf(message) !== null;
  const reminders: ReminderHandlers = {
    onPick: (at) => saved.remind(message.id, at),
    onCustom: () => saved.pickTime(message.id),
  };
  const entries: MenuEntry[] = [
    ...(onReact === null
      ? []
      : [
          {
            testId: "message-react-item",
            icon: SmilePlus,
            label: texts.addReaction,
            run: onReact,
            handsOverFocus: true,
          },
        ]),
    { testId: "message-copy-link", icon: Link, label: texts.copyLink, run: () => handlers.copyLink(message) },
    ...(canCopyText && said(message).body !== ""
      ? [{ testId: "message-copy-text", icon: Copy, label: texts.copyText, run: () => handlers.copyText(message) }]
      : []),
    // In an archived channel too: the read state belongs to the person, not to the channel.
    ...(markUnread === null
      ? []
      : [{ testId: "message-mark-unread", icon: CircleDot, label: texts.markUnread, run: () => markUnread(message) }]),
    // Likewise what they saved for themselves. A message that deletes itself is not there to come back to (3.7).
    ...(isSelfDeleting(message)
      ? []
      : [
          {
            testId: mark === null ? "message-save" : "message-unsave",
            icon: mark === null ? Bookmark : BookmarkX,
            label: mark === null ? messages.saved.save : messages.saved.remove,
            run: () => (mark === null ? saved.save(message.id) : saved.remove(message.id)),
          },
          {
            testId: "message-remind",
            icon: AlarmClock,
            label: mark === null || mark.remindAt === null ? messages.saved.remind : messages.saved.changeReminder,
            run: () => {},
            remind: true,
          },
        ]),
    ...(openThread !== null && canReply
      ? [
          {
            testId: "message-reply-in-thread",
            icon: MessageSquare,
            label: messages.thread.reply,
            run: () => openThread(message),
          },
        ]
      : []),
    // Also from an archived channel: nothing changes there.
    ...(canForward(message)
      ? [
          {
            testId: "message-forward",
            icon: Forward,
            label: messages.forward.action,
            run: () => handlers.forward(message),
          },
        ]
      : []),
    ...(message.reactions.length > 0
      ? [
          {
            testId: "message-show-reactions",
            icon: Smile,
            label: messages.reactions.show,
            run: () => handlers.showReactions(message),
          },
        ]
      : []),
    ...(own && showSeen !== null
      ? [{ testId: "message-show-seen", icon: Eye, label: texts.seen.show, run: () => showSeen(message) }]
      : []),
    ...(canPin
      ? [
          {
            testId: pinned ? "message-unpin" : "message-pin",
            icon: pinned ? PinOff : Pin,
            label: pinned ? messages.pins.unpin : messages.pins.pin,
            run: () => handlers.togglePin(message),
          },
        ]
      : []),
    ...(canEdit
      ? [
          {
            testId: "message-edit",
            icon: PenLine,
            label: texts.edit,
            run: () => handlers.startEdit(message),
            handsOverFocus: true,
            apart: true,
          },
        ]
      : []),
    ...(hasVersions
      ? [
          {
            testId: "message-show-versions",
            icon: History,
            label: messages.versions.show,
            run: () => handlers.showVersions(message),
            apart: !canEdit,
          },
        ]
      : []),
    ...(canDelete
      ? [
          {
            testId: "message-delete",
            icon: Trash2,
            label: texts.delete,
            run: () => handlers.remove(message),
            danger: true,
            apart: !canEdit && !hasVersions,
          },
        ]
      : []),
  ];
  const choose = (entry: Pick<MenuEntry, "run" | "handsOverFocus">) => {
    handsOverFocus.current = entry.handsOverFocus === true;
    entry.run();
  };
  // From the menu closing until focus is back on its button, a moment later, nothing else holds the toolbar the button
  // sits in: `data-closing` does (message-actions.tsx), so that it does not blink.
  const [closing, setClosing] = useState(false);
  const changeOpen = (next: boolean) => {
    if (open && !next) {
      setClosing(true);
    }
    onOpenChange(next);
  };
  const keepFocusAway = (event: Event) => {
    setClosing(false);
    if (handsOverFocus.current) {
      handsOverFocus.current = false;
      event.preventDefault();
    }
  };
  const label = texts.actionsFor({ author });

  if (sheet) {
    return (
      <Sheet open={open} onOpenChange={changeOpen}>
        <DialogTrigger
          ref={triggerRef}
          id={triggerId}
          aria-label={label}
          className={TRIGGER}
          data-closing={closing || undefined}
          data-testid="message-menu"
        >
          <Ellipsis aria-hidden="true" />
        </DialogTrigger>
        <SheetContent
          side="bottom"
          closeLabel={null}
          aria-describedby={undefined}
          onCloseAutoFocus={keepFocusAway}
          data-menu-of={triggerId}
          data-testid="message-menu-content"
        >
          <SheetTitle className="sr-only">{label}</SheetTitle>
          <MessageMenuList
            entries={entries}
            mark={mark}
            reminders={reminders}
            onChoose={(choice) => {
              changeOpen(false);
              choose(choice);
            }}
          />
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <DropdownMenu open={open} onOpenChange={changeOpen}>
      <DropdownMenuTrigger
        ref={triggerRef}
        aria-label={label}
        className={TRIGGER}
        data-closing={closing || undefined}
        data-testid="message-menu"
      >
        <Ellipsis aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-64"
        onCloseAutoFocus={keepFocusAway}
        data-testid="message-menu-content"
      >
        {entries.map((entry) => (
          <Fragment key={entry.testId}>
            {entry.apart && <DropdownMenuSeparator />}
            {entry.remind ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger data-testid={entry.testId}>
                  <entry.icon aria-hidden="true" />
                  {entry.label}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent data-testid="message-remind-content">
                  <ReminderMenuItems mark={mark} {...reminders} />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : (
              <DropdownMenuItem
                variant={entry.danger ? "danger" : "default"}
                onSelect={() => choose(entry)}
                data-testid={entry.testId}
              >
                <entry.icon aria-hidden="true" />
                {entry.label}
              </DropdownMenuItem>
            )}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
