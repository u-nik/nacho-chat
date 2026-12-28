import {
  DoorOpen,
  Ellipsis,
  FolderInput,
  Info,
  Plus,
  Settings,
  Trash2,
  Users,
  Webhook,
  Workflow,
  X,
} from "lucide-react";
import { useState } from "react";
import { ChannelDialog } from "@/components/channel/channel-dialog";
import type { ChannelActions } from "@/components/channel/use-channel-actions";
import { FormDialog } from "@/components/form/form-dialog";
import { CreateLinkDialog } from "@/components/links/create-link-dialog";
import { ChannelGroupForm } from "@/components/sidebar/channel-group-form";
import { useChannelGroups } from "@/components/sidebar/use-channel-groups";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LIMITS } from "@/constants/limits";
import { type ChannelTab, channelTabs } from "@/lib/channel-dialog";
import { groupOf } from "@/lib/channel-groups";
import type { ChannelMenu } from "@/lib/channels";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { type ColumnControl, useColumnButton } from "./column-control";
import { MarkReadItem } from "./mark-read-item";
import { MemberMenuItems } from "./member-menu-items";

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
  const messages = useMessages();
  const texts = messages.channel.menu;
  const [dialog, setDialog] = useState<"group" | "link" | null>(null);
  // The tab the channel's dialog opens at.
  const [tab, setTab] = useState<ChannelTab | null>(null);
  const trigger = useColumnButton(files);
  // "Move to group" is the way that always works, also without dragging (3.24): for a channel the person is in, once
  // their groups are there.
  const { groups, create, place, release } = useChannelGroups(space);
  const grouping = conversation.membership !== null ? groups : null;
  const current = grouping === null ? null : groupOf(grouping, conversation.id);
  const DetailsIcon = menu.editable ? Settings : Info;
  const ending = menu.leave !== "absent" || menu.remove !== "absent";
  const tabs = channelTabs(space, conversation);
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
        <DropdownMenuContent align="end" className="max-w-xs" data-testid="conversation-menu-content">
          <MarkReadItem space={space} conversation={conversation} />
          <DropdownMenuItem
            onSelect={() => setTab(menu.editable ? "settings" : "info")}
            data-testid="conversation-menu-details"
            data-editable={menu.editable}
          >
            <DetailsIcon aria-hidden="true" />
            {menu.editable ? texts.settings : texts.details}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setTab("members")} data-testid="conversation-menu-members">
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
          {tabs.includes("webhooks") && (
            <DropdownMenuItem onSelect={() => setTab("webhooks")} data-testid="conversation-menu-webhooks">
              <Webhook aria-hidden="true" />
              {texts.webhooks}
            </DropdownMenuItem>
          )}
          {tabs.includes("workflows") && (
            <DropdownMenuItem onSelect={() => setTab("workflows")} data-testid="conversation-menu-workflows">
              <Workflow aria-hidden="true" />
              {texts.workflows}
            </DropdownMenuItem>
          )}
          {grouping !== null && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger data-testid="conversation-menu-group" data-group-id={current?.id}>
                <FolderInput aria-hidden="true" />
                {texts.moveToGroup}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-w-xs" data-testid="conversation-menu-group-content">
                {grouping.length > 0 && (
                  <>
                    <DropdownMenuRadioGroup
                      value={current?.id ?? ""}
                      onValueChange={(groupId) => {
                        if (groupId !== current?.id) {
                          place(conversation.id, groupId);
                        }
                      }}
                    >
                      {grouping.map((group) => (
                        <DropdownMenuRadioItem
                          key={group.id}
                          value={group.id}
                          data-testid="conversation-menu-group-item"
                          data-group-id={group.id}
                          data-name={group.name}
                        >
                          <span className="truncate">{group.name}</span>
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuItem
                  disabled={grouping.length >= LIMITS.channelGroupsPerMember}
                  onSelect={() => setDialog("group")}
                  data-testid="conversation-menu-new-group"
                >
                  <Plus aria-hidden="true" />
                  {texts.newGroup}
                </DropdownMenuItem>
                {current !== null && (
                  <DropdownMenuItem
                    onSelect={() => release(conversation.id, current.id)}
                    data-testid="conversation-menu-ungroup"
                  >
                    <X aria-hidden="true" />
                    {texts.removeFromGroup}
                  </DropdownMenuItem>
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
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
      <ChannelDialog
        space={space}
        conversation={conversation}
        openAt={tab}
        onOpenChange={(open) => {
          if (!open) {
            setTab(null);
          }
        }}
      />
      <CreateLinkDialog
        spaceId={space.id}
        conversationId={conversation.id}
        open={dialog === "link"}
        onOpenChange={close}
        fallbackFocus={() => trigger.current}
      />
      {grouping !== null && (
        <FormDialog
          open={dialog === "group"}
          onOpenChange={close}
          title={texts.newGroupTitle}
          description={texts.newGroupText(conversation.name)}
          size="md"
          testId="channel-group-dialog"
          // The entry that opened it sat in the inner menu, which is gone by then.
          fallbackFocus={() => trigger.current}
        >
          <ChannelGroupForm
            submitLabel={messages.sidebar.groups.create}
            onSubmit={(name) => create(name, conversation.id)}
            onClose={() => setDialog(null)}
            inDialog
            testId="channel-group-dialog-form"
          />
        </FormDialog>
      )}
    </>
  );
}
