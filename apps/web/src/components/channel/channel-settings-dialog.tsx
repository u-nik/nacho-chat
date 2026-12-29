import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelSettingsForm } from "./channel-settings-form";

interface ChannelSettingsDialogProps {
  space: Space;
  conversation: Conversation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ChannelSettingsDialog({ space, conversation, open, onOpenChange }: ChannelSettingsDialogProps) {
  const texts = useMessages().channel.settings;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title({ name: conversation.name })}
      description={texts.description}
      size="xl"
      testId="channel-settings-dialog"
    >
      <ChannelSettingsForm space={space} conversation={conversation} />
    </FormDialog>
  );
}
