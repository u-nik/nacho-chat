import { ArrowLeft, ArrowRight, Ellipsis, Link as LinkIcon, PenLine, Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { endDrag, startDrag } from "@/components/layout/use-list-drop";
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
import type { ConversationLink } from "@/types";

export const LINK_TYPE = "application/x-nacho-link";

// With a mouse, the menu appears over the end of the link while the pointer is on it, with the keyboard when it has
// focus. Without a mouse it always stands beside the link.
const MENU = cn(
  "shrink-0 text-muted hover:text-foreground",
  "pointer-fine:absolute pointer-fine:inset-y-0 pointer-fine:right-0 pointer-fine:bg-surface-raised",
  "pointer-fine:pointer-events-none pointer-fine:opacity-0",
  "pointer-fine:group-hover/link:pointer-events-auto pointer-fine:group-hover/link:opacity-100",
  "pointer-fine:focus-visible:pointer-events-auto pointer-fine:focus-visible:opacity-100",
  "pointer-fine:data-[state=open]:pointer-events-auto pointer-fine:data-[state=open]:opacity-100",
);

// The insertion line in `accent` before or after an entry of a row that takes a drop (`dropMark`).
const DROP_MARK =
  "data-[drop=after]:after:absolute data-[drop=after]:after:inset-y-1 data-[drop=after]:after:right-0 data-[drop=after]:after:border-r-2 data-[drop=after]:after:border-accent data-[drop=before]:before:absolute data-[drop=before]:before:inset-y-1 data-[drop=before]:before:left-0 data-[drop=before]:before:border-l-2 data-[drop=before]:before:border-accent";

interface LinkEntryProps {
  link: ConversationLink;
  index: number;
  count: number;
  writable: boolean;
  // Where the insertion line shows while another link is dragged over the row.
  mark: "before" | "after" | undefined;
  onEdit: () => void;
  onMove: (position: number) => void;
  onRemove: () => void;
}

// A link below a conversation's header: it opens in a new tab. Whoever may write in the conversation drags it to another
// place; its menu moves, changes and removes it as well.
export function LinkEntry({ link, index, count, writable, mark, onEdit, onMove, onRemove }: LinkEntryProps) {
  const messages = useMessages();
  const texts = messages.conversationLinks;
  const menuButton = useRef<HTMLButtonElement>(null);
  const movedByMenu = useRef(false);
  const shownAt = useRef(index);
  useEffect(() => {
    // Moving takes the entry out of the document for a moment, and focus from its menu's button: once the link stands
    // at its new place, focus goes back there.
    if (shownAt.current !== index && movedByMenu.current) {
      movedByMenu.current = false;
      menuButton.current?.focus();
    }
    shownAt.current = index;
  }, [index]);
  const moveTo = (position: number) => {
    movedByMenu.current = true;
    onMove(position);
  };
  return (
    <li
      className={cn("group/link relative flex shrink-0 items-center", DROP_MARK)}
      data-testid="link-entry"
      data-link-id={link.id}
      data-title={link.title}
      data-drop-index={index}
      data-drop={mark}
    >
      <a
        href={link.url}
        target="_blank"
        rel="noopener noreferrer"
        title={`${link.title}\n${link.url}`}
        className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "max-w-56 px-2")}
        // Without it the browser's own drag of a link stays (to a tab, to the bookmarks); `false` would turn that off.
        draggable={writable || undefined}
        onDragStart={writable ? (event) => startDrag(event, LINK_TYPE, link.id) : undefined}
        onDragEnd={writable ? endDrag : undefined}
        data-testid="link-open"
      >
        {link.emoji === null ? (
          <LinkIcon aria-hidden="true" className="text-muted" />
        ) : (
          <span aria-hidden="true">{link.emoji}</span>
        )}
        <span className="truncate">{link.title}</span>
        <span className="sr-only">{messages.message.newTab}</span>
      </a>
      {writable && (
        <DropdownMenu>
          <DropdownMenuTrigger
            ref={menuButton}
            aria-label={texts.actionsFor({ title: link.title })}
            title={texts.actionsFor({ title: link.title })}
            className={cn(buttonVariants({ variant: "ghost", size: "icon" }), MENU)}
            data-testid="link-menu"
          >
            <Ellipsis aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" data-testid="link-menu-content">
            <DropdownMenuItem onSelect={onEdit} data-testid="link-edit">
              <PenLine aria-hidden="true" />
              {texts.edit}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={index === 0} onSelect={() => moveTo(index - 1)} data-testid="link-move-left">
              <ArrowLeft aria-hidden="true" />
              {texts.moveLeft}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={index === count - 1}
              onSelect={() => moveTo(index + 1)}
              data-testid="link-move-right"
            >
              <ArrowRight aria-hidden="true" />
              {texts.moveRight}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="danger" onSelect={onRemove} data-testid="link-remove">
              <Trash2 aria-hidden="true" />
              {texts.remove}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}
