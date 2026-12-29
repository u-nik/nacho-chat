import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelMembers } from "./channel-members";

interface ChannelMembersDialogProps {
  space: Space;
  conversation: Conversation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ChannelMembersDialog({ space, conversation, open, onOpenChange }: ChannelMembersDialogProps) {
  const texts = useMessages().channel.members;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title({ name: conversation.name })}
      description={texts.description}
      size="xl"
      testId="channel-members-dialog"
    >
      <ChannelMembers space={space} conversation={conversation} />
    </FormDialog>
  );
}
