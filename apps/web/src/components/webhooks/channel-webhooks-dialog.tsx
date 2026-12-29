import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelWebhooks } from "./channel-webhooks";

interface ChannelWebhooksDialogProps {
  space: Space;
  conversation: Conversation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ChannelWebhooksDialog({ space, conversation, open, onOpenChange }: ChannelWebhooksDialogProps) {
  const texts = useMessages().webhooks;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title({ name: conversation.name })}
      description={texts.description}
      size="xl"
      testId="channel-webhooks-dialog"
    >
      <ChannelWebhooks space={space} conversation={conversation} />
    </FormDialog>
  );
}
