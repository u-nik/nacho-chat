import { DoorOpen, Ellipsis, Info, Settings, Trash2, Users } from "lucide-react";
import { useState } from "react";
import { ChannelMembersDialog } from "@/components/channel/channel-members-dialog";
import { ChannelSettingsDialog } from "@/components/channel/channel-settings-dialog";
import type { ChannelActions } from "@/components/channel/use-channel-actions";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ChannelMenu } from "@/lib/channels";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

interface ConversationMenuProps {
  space: Space;
  conversation: Conversation;
  menu: ChannelMenu;
  actions: ChannelActions;
}

// Das Menü in der Kopfzeile eines Channels; es zeigt nur, was `channelMenu` für diese Person an diesem Channel erlaubt. Was der Server grundsätzlich ablehnt, steht als Satz da statt als Eintrag.
export function ConversationMenu({ space, conversation, menu, actions }: ConversationMenuProps) {
  const texts = useMessages().channel.menu;
  const [dialog, setDialog] = useState<"settings" | "members" | null>(null);
  const DetailsIcon = menu.editable ? Settings : Info;
  const ending = menu.leave !== "absent" || menu.remove !== "absent";
  const close = (open: boolean) => {
    if (!open) {
      setDialog(null);
    }
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={texts.label(conversation.name)}
          disabled={actions.departing}
          className={buttonVariants({ variant: "ghost", size: "icon" })}
          data-testid="conversation-menu"
        >
          <Ellipsis aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-xs" data-testid="conversation-menu-content">
          <DropdownMenuItem
            onSelect={() => setDialog("settings")}
            data-testid="conversation-menu-details"
            data-editable={menu.editable}
          >
            <DetailsIcon aria-hidden="true" />
            {menu.editable ? texts.settings : texts.details}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog("members")} data-testid="conversation-menu-members">
            <Users aria-hidden="true" />
            {texts.members}
          </DropdownMenuItem>
          {ending && <DropdownMenuSeparator />}
          {menu.leave === "offered" && (
            <DropdownMenuItem
              variant="danger"
              onSelect={() => actions.leave(conversation)}
              data-testid="conversation-menu-leave"
            >
              <DoorOpen aria-hidden="true" />
              {texts.leave}
            </DropdownMenuItem>
          )}
          {menu.leave === "main" && (
            <DropdownMenuLabel data-testid="conversation-menu-leave-note">{texts.leaveMain}</DropdownMenuLabel>
          )}
          {menu.remove === "offered" && (
            <DropdownMenuItem
              variant="danger"
              onSelect={() => actions.remove(conversation)}
              data-testid="conversation-menu-delete"
            >
              <Trash2 aria-hidden="true" />
              {texts.delete}
            </DropdownMenuItem>
          )}
          {(menu.remove === "default" || menu.remove === "main") && (
            <DropdownMenuLabel data-testid="conversation-menu-delete-note" data-reason={menu.remove}>
              {menu.remove === "main" ? texts.deleteMain : texts.deleteDefault}
            </DropdownMenuLabel>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <ChannelSettingsDialog
        space={space}
        conversation={conversation}
        actions={actions}
        open={dialog === "settings"}
        onOpenChange={close}
      />
      <ChannelMembersDialog
        space={space}
        conversation={conversation}
        open={dialog === "members"}
        onOpenChange={close}
      />
    </>
  );
}
