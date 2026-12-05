import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelSettingsForm } from "./channel-settings-form";
import type { ChannelActions } from "./use-channel-actions";

interface ChannelSettingsDialogProps {
  space: Space;
  conversation: Conversation;
  actions: ChannelActions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ChannelSettingsDialog({
  space,
  conversation,
  actions,
  open,
  onOpenChange,
}: ChannelSettingsDialogProps) {
  const texts = useMessages().channel.settings;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title(conversation.name)}
      description={texts.description}
      testId="channel-settings-dialog"
    >
      <ChannelSettingsForm space={space} conversation={conversation} actions={actions} />
    </FormDialog>
  );
}
