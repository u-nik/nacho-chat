import { Ellipsis, Link2, MailOpen, PenLine, Trash2 } from "lucide-react";
import { type RefObject, useRef } from "react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Message } from "@/types";
import type { MessageActionHandlers } from "./use-message-actions";

interface MessageMenuProps {
  message: Message;
  // Der angezeigte Name, für die Beschriftung der Schaltfläche.
  author: string;
  canEdit: boolean;
  canDelete: boolean;
  handlers: MessageActionHandlers;
  triggerRef: RefObject<HTMLButtonElement | null>;
}

// Das Menü an einer Nachricht. Mit der Maus erscheint es beim Überfahren der Zeile, mit der Tastatur steht es in der Reihenfolge der Tab-Taste.
export function MessageMenu({ message, author, canEdit, canDelete, handlers, triggerRef }: MessageMenuProps) {
  const texts = useMessages().message;
  // Nach „Bearbeiten“ gehört der Fokus dem Bearbeitungsfeld, nicht wieder der Schaltfläche des Menüs.
  const handsOverFocus = useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        ref={triggerRef}
        aria-label={texts.actionsFor(author)}
        className={cn(
          buttonVariants({ variant: "secondary", size: "icon" }),
          "pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100 pointer-fine:data-[state=open]:opacity-100",
        )}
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
        <DropdownMenuItem onSelect={() => handlers.markUnread(message)} data-testid="message-mark-unread">
          <MailOpen aria-hidden="true" />
          {texts.markUnread}
        </DropdownMenuItem>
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
