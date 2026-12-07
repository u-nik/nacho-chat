import { Ellipsis, Link2, MailOpen, MessageSquareReply, PenLine, Smile, Trash2 } from "lucide-react";
import { type RefObject, useRef } from "react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useMessages } from "@/messages";
import type { Message } from "@/types";
import type { MessageActionHandlers } from "./use-message-actions";

interface MessageMenuProps {
  message: Message;
  // Der angezeigte Name, für die Beschriftung der Schaltfläche.
  author: string;
  canEdit: boolean;
  canDelete: boolean;
  // In einem archivierten Channel lässt sich ein Thread lesen, aber nicht fortsetzen.
  canReply: boolean;
  handlers: MessageActionHandlers;
  triggerRef: RefObject<HTMLButtonElement | null>;
}

// Das Menü an einer Nachricht; es steht in der Werkzeugleiste ihrer Zeile.
export function MessageMenu({ message, author, canEdit, canDelete, canReply, handlers, triggerRef }: MessageMenuProps) {
  const messages = useMessages();
  const texts = messages.message;
  const { markUnread, openThread } = handlers;
  // Nach „Bearbeiten“ gehört der Fokus dem Bearbeitungsfeld, nicht wieder der Schaltfläche des Menüs.
  const handsOverFocus = useRef(false);
  return (
    <DropdownMenu>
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
        <DropdownMenuItem onSelect={() => handlers.copyLink(message)} data-testid="message-copy-link">
          <Link2 aria-hidden="true" />
          {texts.copyLink}
        </DropdownMenuItem>
        {/* Auch in einem archivierten Channel: Der Lesestand gehört der Person, nicht dem Channel. */}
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
