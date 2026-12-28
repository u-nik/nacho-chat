import { DoorOpen, Ellipsis, Info, Settings, Trash2, Users, Webhook, Workflow } from "lucide-react";
import { useState } from "react";
import { ChannelMembersDialog } from "@/components/channel/channel-members-dialog";
import { ChannelSettingsDialog } from "@/components/channel/channel-settings-dialog";
import type { ChannelActions } from "@/components/channel/use-channel-actions";
import { useMenuHandover } from "@/components/layout/use-menu-handover";
import { CreateLinkDialog } from "@/components/links/create-link-dialog";
import { useChannelGroups } from "@/components/sidebar/use-channel-groups";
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
import { ChannelWorkflowsDialog } from "@/components/workflows/channel-workflows-dialog";
import type { ChannelMenu } from "@/lib/channels";
import { webhookRights } from "@/lib/webhooks";
import { channelWorkflowRights } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { type ColumnControl, useColumnButton } from "./column-control";
import { GroupSubmenu } from "./group-submenu";
import { MarkReadItem } from "./mark-read-item";
import { MemberMenuItems } from "./member-menu-items";
import { NewGroupDialog } from "./new-group-dialog";

interface ConversationMenuProps {
  space: Space;
  conversation: Conversation;
  menu: ChannelMenu;
  actions: ChannelActions;
  // Set in a narrow window, where the header has no button for the files.
  files: ColumnControl | null;
}

// The menu in a channel's header; it shows only what `channelMenu` allows this person on this channel. Whatever the
// server refuses in principle appears as a sentence instead of an entry.
export function ConversationMenu({ space, conversation, menu, actions, files }: ConversationMenuProps) {
  const texts = useMessages().channel.menu;
  const [dialog, setDialog] = useState<"settings" | "members" | "webhooks" | "workflows" | "group" | "link" | null>(
    null,
  );
  const trigger = useColumnButton(files);
  const handover = useMenuHandover();
  const groups = useChannelGroups(space);
  const DetailsIcon = menu.editable ? Settings : Info;
  const ending = menu.leave !== "absent" || menu.remove !== "absent";
  // Webhooks post as bots: whoever may manage bots sees them (3.23).
  const webhooks = webhookRights(space, conversation).manage;
  // What is switched on in the channel: everybody in it sees it (3.25).
  const workflows = channelWorkflowRights(space, conversation).see;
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
          aria-label={texts.label(conversation.name)}
          disabled={actions.departing}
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
          {conversation.membership !== null && (
            <MemberMenuItems
              space={space}
              conversation={conversation}
              files={files}
              onAddLink={() => setDialog("link")}
            />
          )}
          {webhooks && (
            <DropdownMenuItem onSelect={() => setDialog("webhooks")} data-testid="conversation-menu-webhooks">
              <Webhook aria-hidden="true" />
              {texts.webhooks}
            </DropdownMenuItem>
          )}
          {workflows && (
            <DropdownMenuItem onSelect={() => setDialog("workflows")} data-testid="conversation-menu-workflows">
              <Workflow aria-hidden="true" />
              {texts.workflows}
            </DropdownMenuItem>
          )}
          <GroupSubmenu
            conversation={conversation}
            groups={groups}
            onNewGroup={() => {
              handover.handOver();
              setDialog("group");
            }}
          />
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
      <CreateLinkDialog
        spaceId={space.id}
        conversationId={conversation.id}
        open={dialog === "link"}
        onOpenChange={close}
        fallbackFocus={() => trigger.current}
      />
      <NewGroupDialog
        conversation={conversation}
        name={conversation.name}
        groups={groups}
        open={dialog === "group"}
        onOpenChange={close}
        fallbackFocus={() => trigger.current}
      />
      {workflows && (
        <ChannelWorkflowsDialog
          space={space}
          conversation={conversation}
          open={dialog === "workflows"}
          onOpenChange={close}
        />
      )}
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
