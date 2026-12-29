import { FolderInput, Plus, X } from "lucide-react";
import type { ChannelGroups } from "@/components/sidebar/use-channel-groups";
import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { LIMITS } from "@/constants/limits";
import { groupOf } from "@/lib/channel-groups";
import { useMessages } from "@/messages";
import type { Conversation } from "@/types";

interface GroupSubmenuProps {
  conversation: Conversation;
  // From the menu around it, which stays when its content closes.
  groups: ChannelGroups;
  // Opens the dialog for the name (NewGroupDialog), which belongs to the menu around it as well, and hands focus over to
  // it (useMenuHandover).
  onNewGroup: () => void;
}

// "Move to group" in the menu of a channel or a direct message, the way that always works, also without dragging
// (specification 3.24): for a conversation the person is in, once their groups are there.
export function GroupSubmenu({ conversation, groups: { groups, place, release }, onNewGroup }: GroupSubmenuProps) {
  const texts = useMessages().channel.menu;
  if (conversation.membership === null || groups === null) {
    return null;
  }
  const current = groupOf(groups, conversation.id);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-testid="conversation-menu-group" data-group-id={current?.id}>
        <FolderInput aria-hidden="true" />
        {texts.moveToGroup}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-w-xs" data-testid="conversation-menu-group-content">
        {groups.length > 0 && (
          <>
            <DropdownMenuRadioGroup
              value={current?.id ?? ""}
              onValueChange={(groupId) => {
                if (groupId !== current?.id) {
                  place(conversation.id, groupId);
                }
              }}
            >
              {groups.map((group) => (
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
          disabled={groups.length >= LIMITS.channelGroupsPerMember}
          onSelect={onNewGroup}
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
  );
}
