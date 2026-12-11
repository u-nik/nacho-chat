import { DoorOpen, Ellipsis, Info, Settings, Trash2, Users, Webhook } from "lucide-react";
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
import { ChannelWebhooksDialog } from "@/components/webhooks/channel-webhooks-dialog";
import type { ChannelMenu } from "@/lib/channels";
import { webhookRights } from "@/lib/webhooks";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

interface ConversationMenuProps {
  space: Space;
  conversation: Conversation;
  menu: ChannelMenu;
  actions: ChannelActions;
}

// The menu in a channel's header; it shows only what `channelMenu` allows this person on this channel. Whatever the
// server refuses in principle appears as a sentence instead of an entry.
export function ConversationMenu({ space, conversation, menu, actions }: ConversationMenuProps) {
  const texts = useMessages().channel.menu;
  const [dialog, setDialog] = useState<"settings" | "members" | "webhooks" | null>(null);
  const DetailsIcon = menu.editable ? Settings : Info;
  const ending = menu.leave !== "absent" || menu.remove !== "absent";
  // Webhooks post as bots: whoever may manage bots sees them (3.23).
  const webhooks = webhookRights(space.membership.role, space.settings, conversation).manage;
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
          {webhooks && (
            <DropdownMenuItem onSelect={() => setDialog("webhooks")} data-testid="conversation-menu-webhooks">
              <Webhook aria-hidden="true" />
              {texts.webhooks}
            </DropdownMenuItem>
          )}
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
        open={dialog === "settings"}
        onOpenChange={close}
      />
      <ChannelMembersDialog
        space={space}
        conversation={conversation}
        open={dialog === "members"}
        onOpenChange={close}
      />
      {webhooks && (
        <ChannelWebhooksDialog
          space={space}
          conversation={conversation}
          open={dialog === "webhooks"}
          onOpenChange={close}
        />
      )}
    </>
  );
}
