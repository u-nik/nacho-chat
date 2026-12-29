import { SubmitButton } from "@/components/form/submit-button";
import { GroupPicker } from "@/components/groups/group-picker";
import { MemberPicker } from "@/components/members/member-picker";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { canAddToChannel } from "@/lib/permissions";
import { type Messages, useMessages } from "@/messages";
import type { Conversation, Group, Member, Space } from "@/types";

// "Add", with what is chosen.
function submitLabel(
  texts: Messages["channel"]["members"]["adding"]["submit"],
  members: number,
  groups: number,
): string {
  if (members > 0) {
    return groups > 0 ? texts.both({ members, groups }) : texts.members({ members });
  }
  return groups > 0 ? texts.groups({ groups }) : texts.none;
}

interface AddChannelMembersProps {
  space: Space;
  conversation: Conversation;
  selected: readonly Member[];
  onToggle: (member: Member) => void;
  // Groups are offered: not in the copy of a shared channel (3.27).
  groups: boolean;
  // The IDs of the chosen groups: their active members join the channel once.
  selectedGroups: readonly string[];
  onToggleGroup: (group: Group) => void;
  onAdd: (memberIds: string[], groupIds: string[]) => void;
  onBack: () => void;
  busy: boolean;
}

// "Add" on the tab "Members" of a channel's dialog: groups of the Space, whose active members join once, and the active
// members of the Space who do not belong to the channel yet. The server knows who they are; neither list of members is
// loaded in full.
export function AddChannelMembers({
  space,
  conversation,
  selected,
  onToggle,
  groups,
  selectedGroups,
  onToggleGroup,
  onAdd,
  onBack,
  busy,
}: AddChannelMembersProps) {
  const messages = useMessages();
  const texts = messages.channel.members.adding;
  const inChannel = conversation.membership !== null;
  const isPublic = conversation.kind === "public";
  // Only whoever manages guests adds one: it widens what the guest sees. The main channel takes none, whoever asks. From
  // outside a public channel, managing guests adds nobody else.
  const lockOf = (member: Member) => {
    if (member.role !== "guest") {
      return canAddToChannel(space, inChannel, isPublic) ? null : texts.guestsOnly;
    }
    if (conversation.isMain) {
      return texts.guestMainLocked;
    }
    return canAddToChannel(space, inChannel, isPublic, true) ? null : texts.guestLocked;
  };
  const nothing = selected.length === 0 && selectedGroups.length === 0;
  return (
    <form
      className="flex flex-1 flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !nothing) {
          onAdd(
            selected.map((member) => member.id),
            [...selectedGroups],
          );
        }
      }}
      data-testid="add-channel-members"
    >
      <div className="flex flex-col gap-3">
        <h3 className="text-heading">{texts.title}</h3>
        <MemberPicker
          space={space}
          outside={conversation.id}
          selected={selected}
          onToggle={onToggle}
          disabled={busy}
          none={texts.none}
          noneTestId="add-channel-members-none"
          lockOf={lockOf}
        />
      </div>
      {groups && (
        <div className="flex flex-col gap-3" data-testid="add-channel-groups">
          <div className="flex flex-col gap-1">
            <h3 className="text-heading">{texts.groups}</h3>
            <p className="text-caption text-muted">{texts.groupsHint}</p>
          </div>
          <GroupPicker spaceId={space.id} selected={selectedGroups} onToggle={onToggleGroup} disabled={busy} />
        </div>
      )}
      <DialogFooter>
        <Button variant="secondary" disabled={busy} onClick={onBack} data-testid="add-channel-members-back">
          {messages.common.back}
        </Button>
        <SubmitButton
          busy={busy}
          disabled={nothing}
          label={submitLabel(texts.submit, selected.length, selectedGroups.length)}
          busyLabel={texts.submitting}
          data-testid="add-channel-members-submit"
        />
      </DialogFooter>
    </form>
  );
}
