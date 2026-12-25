import {
  CircleDot,
  Copy,
  Ellipsis,
  Forward,
  Link,
  type LucideIcon,
  MessageSquare,
  PenLine,
  Pin,
  PinOff,
  Smile,
  SmilePlus,
  Trash2,
} from "lucide-react";
import { Fragment, type RefObject, useId, useRef, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import { DialogTrigger } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { canForward, said } from "@/lib/forwarding";
import { pinOf } from "@/lib/pins";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Message } from "@/types";
import type { MessageActionHandlers } from "./use-message-actions";

interface MessageMenuProps {
  message: Message;
  // The displayed name, for the button's label.
  author: string;
  canEdit: boolean;
  canDelete: boolean;
  // In an archived channel a thread can be read but not continued, and pins stay as they are.
  canReply: boolean;
  canPin: boolean;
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

interface Entry {
  testId: string;
  icon: LucideIcon;
  label: string;
  run: () => void;
  // Editing and reacting take focus to the editing field or the picker, not back to the menu's button.
  handsOverFocus?: boolean;
  danger?: boolean;
  // Editing and deleting stand apart from the rest.
  apart?: boolean;
}

const TRIGGER = cn(buttonVariants({ variant: "ghost", size: "icon" }), "text-muted hover:text-foreground");
const SHEET_ITEM =
  "flex min-h-touch w-full items-center gap-3 rounded-control px-3 text-left text-body transition-colors hover:bg-surface-raised [&_svg]:size-4 [&_svg]:shrink-0";

// The menu on a message; it sits in the toolbar of its row.
export function MessageMenu({
  message,
  author,
  canEdit,
  canDelete,
  canReply,
  canPin,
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
  const { markUnread, openThread } = handlers;
  const handsOverFocus = useRef(false);
  // The sheet names its button, so that a dialog opened from it returns focus there (focusOrigin).
  const triggerId = useId();
  const pinned = pinOf(message) !== null;
  const entries: Entry[] = [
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
    ...(canDelete
      ? [
          {
            testId: "message-delete",
            icon: Trash2,
            label: texts.delete,
            run: () => handlers.remove(message),
            danger: true,
            apart: !canEdit,
          },
        ]
      : []),
  ];
  const choose = (entry: Entry) => {
    handsOverFocus.current = entry.handsOverFocus === true;
    entry.run();
  };
  // From the menu closing until focus is back on its button, a moment later, nothing else holds the toolbar the button
  // sits in: `data-closing` does (message-row.tsx), so that it does not blink.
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
  const label = texts.actionsFor(author);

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
          <ul className="flex flex-col gap-1 overflow-y-auto p-2">
            {entries.map((entry) => (
              <li key={entry.testId} className={cn(entry.apart && "mt-1 border-t border-border pt-2")}>
                <button
                  type="button"
                  className={cn(SHEET_ITEM, entry.danger && "text-danger hover:bg-danger/10")}
                  onClick={() => {
                    changeOpen(false);
                    choose(entry);
                  }}
                  data-testid={entry.testId}
                >
                  <entry.icon aria-hidden="true" />
                  {entry.label}
                </button>
              </li>
            ))}
          </ul>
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
            <DropdownMenuItem
              variant={entry.danger ? "danger" : "default"}
              onSelect={() => choose(entry)}
              data-testid={entry.testId}
            >
              <entry.icon aria-hidden="true" />
              {entry.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
