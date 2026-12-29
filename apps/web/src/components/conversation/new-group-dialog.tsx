import { FormDialog } from "@/components/form/form-dialog";
import { ChannelGroupForm } from "@/components/sidebar/channel-group-form";
import type { ChannelGroups } from "@/components/sidebar/use-channel-groups";
import { isChannel } from "@/lib/conversations";
import { useMessages } from "@/messages";
import type { Conversation } from "@/types";

interface NewGroupDialogProps {
  conversation: Conversation;
  name: string;
  groups: ChannelGroups;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // The entry that opened it sat in the inner menu, which is gone by then.
  fallbackFocus: () => HTMLElement | null;
}

// "New group …" in "Move to group" (GroupSubmenu): the name of the group that the conversation goes into.
export function NewGroupDialog({ conversation, name, groups, open, onOpenChange, fallbackFocus }: NewGroupDialogProps) {
  const messages = useMessages();
  const texts = messages.channel.menu;
  if (groups.groups === null) {
    return null;
  }
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.newGroupTitle}
      description={isChannel(conversation) ? texts.newGroupText({ name }) : texts.newGroupDirectText({ name })}
      size="md"
      testId="channel-group-dialog"
      fallbackFocus={fallbackFocus}
    >
      <ChannelGroupForm
        submitLabel={messages.sidebar.groups.create}
        onSubmit={(groupName) => groups.create(groupName, conversation.id)}
        onClose={() => onOpenChange(false)}
        inDialog
        testId="channel-group-dialog-form"
      />
    </FormDialog>
  );
}
