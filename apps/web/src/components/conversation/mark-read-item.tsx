import { CheckCheck } from "lucide-react";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { useConversationUnread } from "./use-conversation-unread";
import { useMarkRead } from "./use-mark-read";

interface MarkReadItemProps {
  space: Space;
  conversation: Conversation;
}

// First in the menu of a conversation, a channel's as well as a direct message's, while something in it is unread. It
// looks each time the menu opens, and as long as it is open.
export function MarkReadItem({ space, conversation }: MarkReadItemProps) {
  const messages = useMessages();
  const markRead = useMarkRead(space);
  if (!useConversationUnread(space, conversation)) {
    return null;
  }
  return (
    <>
      <DropdownMenuItem onSelect={() => markRead.conversation(conversation)} data-testid="conversation-menu-mark-read">
        <CheckCheck aria-hidden="true" />
        {messages.markRead.item}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}
