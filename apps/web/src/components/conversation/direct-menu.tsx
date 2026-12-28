import { Ellipsis } from "lucide-react";
import { useState } from "react";
import { CreateLinkDialog } from "@/components/links/create-link-dialog";
import { useConversationLinks } from "@/components/links/use-conversation-links";
import { buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { favoriteOf } from "@/lib/conversations";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { type ColumnControl, useColumnButton } from "./column-control";
import { MarkReadItem } from "./mark-read-item";
import { MemberMenuItems } from "./member-menu-items";
import { useConversationUnread } from "./use-conversation-unread";

interface DirectMenuProps {
  space: Space;
  conversation: Conversation;
  name: string;
  files: ColumnControl | null;
}

// The menu in the header of a direct message, which has no settings, members to manage or end like a channel's.
export function DirectMenu({ space, conversation, name, files }: DirectMenuProps) {
  const texts = useMessages().conversation;
  const [adding, setAdding] = useState(false);
  const trigger = useColumnButton(files);
  const { writable } = useConversationLinks(space, conversation);
  const unread = useConversationUnread(space, conversation);
  // A pod of an earlier release may know neither stars nor links: beside the header's button for the files, only what is
  // unread gives the menu an entry then.
  if (files === null && favoriteOf(conversation) === null && !writable && !unread) {
    return null;
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={trigger}
          aria-label={texts.actionsFor(name)}
          className={buttonVariants({ variant: "ghost", size: "icon" })}
          data-testid="conversation-menu"
        >
          <Ellipsis aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-xs" data-testid="conversation-menu-content">
          <MarkReadItem space={space} conversation={conversation} />
          <MemberMenuItems space={space} conversation={conversation} files={files} onAddLink={() => setAdding(true)} />
        </DropdownMenuContent>
      </DropdownMenu>
      <CreateLinkDialog
        spaceId={space.id}
        conversationId={conversation.id}
        open={adding}
        onOpenChange={setAdding}
        fallbackFocus={() => trigger.current}
      />
    </>
  );
}
