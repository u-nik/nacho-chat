import { Ellipsis } from "lucide-react";
import { useState } from "react";
import { useMenuHandover } from "@/components/layout/use-menu-handover";
import { CreateLinkDialog } from "@/components/links/create-link-dialog";
import { useConversationLinks } from "@/components/links/use-conversation-links";
import { useChannelGroups } from "@/components/sidebar/use-channel-groups";
import { buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { favoriteOf } from "@/lib/conversations";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { type ColumnControl, useColumnButton } from "./column-control";
import { GroupSubmenu } from "./group-submenu";
import { MarkReadItem } from "./mark-read-item";
import { MemberMenuItems } from "./member-menu-items";
import { NewGroupDialog } from "./new-group-dialog";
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
  const [dialog, setDialog] = useState<"link" | "group" | null>(null);
  const trigger = useColumnButton(files);
  const handover = useMenuHandover();
  const { writable } = useConversationLinks(space, conversation);
  const unread = useConversationUnread(space, conversation);
  const groups = useChannelGroups(space);
  // While neither the links nor the groups are there, because they load or could not be loaded, and a pod of an earlier
  // release knows no stars, only what is unread gives the menu an entry beside the header's button for the files.
  if (files === null && favoriteOf(conversation) === null && !writable && !unread && groups.groups === null) {
    return null;
  }
  const close = (open: boolean) => {
    if (!open) {
      setDialog(null);
    }
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={trigger}
          aria-label={texts.actionsFor({ name })}
          className={buttonVariants({ variant: "ghost", size: "icon" })}
          data-testid="conversation-menu"
        >
          <Ellipsis aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="max-w-xs"
          onCloseAutoFocus={handover.onCloseAutoFocus}
          data-testid="conversation-menu-content"
        >
          <MarkReadItem space={space} conversation={conversation} />
          <MemberMenuItems
            space={space}
            conversation={conversation}
            files={files}
            onAddLink={() => setDialog("link")}
          />
          <GroupSubmenu
            conversation={conversation}
            groups={groups}
            onNewGroup={() => {
              handover.handOver();
              setDialog("group");
            }}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <CreateLinkDialog
        spaceId={space.id}
        conversationId={conversation.id}
        open={dialog === "link"}
        onOpenChange={close}
        fallbackFocus={() => trigger.current}
      />
      <NewGroupDialog
        conversation={conversation}
        name={name}
        groups={groups}
        open={dialog === "group"}
        onOpenChange={close}
        fallbackFocus={() => trigger.current}
      />
    </>
  );
}
