import {
  Copy,
  Ellipsis,
  Link2,
  MailOpen,
  MessageSquareReply,
  PenLine,
  Pin,
  PinOff,
  Smile,
  SmilePlus,
  Trash2,
} from "lucide-react";
import { type RefObject, useRef } from "react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { pinOf } from "@/lib/pins";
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
}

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
}: MessageMenuProps) {
  const messages = useMessages();
  const texts = messages.message;
  const { markUnread, openThread } = handlers;
  // After "Edit" and "React", focus belongs to the editing field or the picker, not to the menu's button again.
  const handsOverFocus = useRef(false);
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        ref={triggerRef}
        aria-label={texts.actionsFor(author)}
        className={buttonVariants({ variant: "secondary", size: "icon" })}
        data-testid="message-menu"
      >
        <Ellipsis aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (handsOverFocus.current) {
            handsOverFocus.current = false;
            event.preventDefault();
          }
        }}
        data-testid="message-menu-content"
      >
        {onReact !== null && (
          <DropdownMenuItem
            onSelect={() => {
              handsOverFocus.current = true;
              onReact();
            }}
            data-testid="message-react-item"
          >
            <SmilePlus aria-hidden="true" />
            {messages.reactions.add}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => handlers.copyLink(message)} data-testid="message-copy-link">
          <Link2 aria-hidden="true" />
          {texts.copyLink}
        </DropdownMenuItem>
        {canCopyText && message.body !== "" && (
          <DropdownMenuItem onSelect={() => handlers.copyText(message)} data-testid="message-copy-text">
            <Copy aria-hidden="true" />
            {texts.copyText}
          </DropdownMenuItem>
        )}
        {/* In an archived channel too: the read state belongs to the person, not to the channel. */}
        {markUnread !== null && (
          <DropdownMenuItem onSelect={() => markUnread(message)} data-testid="message-mark-unread">
            <MailOpen aria-hidden="true" />
            {texts.markUnread}
          </DropdownMenuItem>
        )}
        {openThread !== null && canReply && (
          <DropdownMenuItem onSelect={() => openThread(message)} data-testid="message-reply-in-thread">
            <MessageSquareReply aria-hidden="true" />
            {messages.thread.reply}
          </DropdownMenuItem>
        )}
        {message.reactions.length > 0 && (
          <DropdownMenuItem onSelect={() => handlers.showReactions(message)} data-testid="message-show-reactions">
            <Smile aria-hidden="true" />
            {messages.reactions.show}
          </DropdownMenuItem>
        )}
        {canPin &&
          (pinOf(message) === null ? (
            <DropdownMenuItem onSelect={() => handlers.togglePin(message)} data-testid="message-pin">
              <Pin aria-hidden="true" />
              {messages.pins.pin}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={() => handlers.togglePin(message)} data-testid="message-unpin">
              <PinOff aria-hidden="true" />
              {messages.pins.unpin}
            </DropdownMenuItem>
          ))}
        {(canEdit || canDelete) && <DropdownMenuSeparator />}
        {canEdit && (
          <DropdownMenuItem
            onSelect={() => {
              handsOverFocus.current = true;
              handlers.startEdit(message);
            }}
            data-testid="message-edit"
          >
            <PenLine aria-hidden="true" />
            {texts.edit}
          </DropdownMenuItem>
        )}
        {canDelete && (
          <DropdownMenuItem variant="danger" onSelect={() => handlers.remove(message)} data-testid="message-delete">
            <Trash2 aria-hidden="true" />
            {texts.delete}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
