import { SubmitButton } from "@/components/form/submit-button";
import { MemberPicker } from "@/components/members/member-picker";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { useMessages } from "@/messages";
import type { Conversation, Member, Space } from "@/types";

interface AddChannelMembersProps {
  space: Space;
  conversation: Conversation;
  selected: readonly Member[];
  onToggle: (member: Member) => void;
  onAdd: (memberIds: string[]) => void;
  onBack: () => void;
  busy: boolean;
}

// „Hinzufügen“ im Dialog „Mitglieder“: die aktiven Mitglieder des Space, die dem Channel noch nicht angehören. Wer das ist, weiß der Server; keine der beiden Listen wird ganz geladen.
export function AddChannelMembers({
  space,
  conversation,
  selected,
  onToggle,
  onAdd,
  onBack,
  busy,
}: AddChannelMembersProps) {
  const messages = useMessages();
  const texts = messages.channel.members.adding;
  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && selected.length > 0) {
          onAdd(selected.map((member) => member.id));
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
        />
      </div>
      <DialogFooter>
        <Button variant="secondary" disabled={busy} onClick={onBack} data-testid="add-channel-members-back">
          {messages.common.back}
        </Button>
        <SubmitButton
          busy={busy}
          disabled={selected.length === 0}
          label={texts.submit(selected.length)}
          busyLabel={texts.submitting}
          data-testid="add-channel-members-submit"
        />
      </DialogFooter>
    </form>
  );
}
