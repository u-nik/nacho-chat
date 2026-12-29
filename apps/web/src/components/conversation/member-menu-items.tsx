import { Files, Link } from "lucide-react";
import { useConversationLinks } from "@/components/links/use-conversation-links";
import { DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { LIMITS } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import type { ColumnControl } from "./column-control";
import { FavoriteItem } from "./favorite-item";

interface MemberMenuItemsProps {
  space: Space;
  conversation: Conversation;
  // Set in a narrow window, where the header has no button for the files.
  files: ColumnControl | null;
  onAddLink: () => void;
}

// What the menu of every conversation offers its members, a channel's as well as a direct message's: to mark it as a
// favorite, its files in a narrow window, and to add a link below the header, which is where the first one comes from.
export function MemberMenuItems({ space, conversation, files, onAddLink }: MemberMenuItemsProps) {
  const messages = useMessages();
  const links = useConversationLinks(space, conversation);
  return (
    <>
      <FavoriteItem space={space} conversation={conversation} />
      {files !== null && (
        <DropdownMenuItem onSelect={files.toggle} data-testid="conversation-menu-files">
          <Files aria-hidden="true" />
          {messages.conversationFiles.button}
        </DropdownMenuItem>
      )}
      {links.writable && (
        <DropdownMenuItem disabled={links.full} onSelect={onAddLink} data-testid="conversation-menu-add-link">
          <Link aria-hidden="true" />
          {messages.conversationLinks.add}
        </DropdownMenuItem>
      )}
      {links.writable && links.full && (
        <DropdownMenuLabel data-testid="conversation-menu-links-full">
          {messages.conversationLinks.limitReached({ max: LIMITS.linksPerConversation })}
        </DropdownMenuLabel>
      )}
    </>
  );
}
