import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelWorkflows } from "./channel-workflows";

interface ChannelWorkflowsDialogProps {
  space: Space;
  conversation: Conversation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ChannelWorkflowsDialog({ space, conversation, open, onOpenChange }: ChannelWorkflowsDialogProps) {
  const texts = useMessages().workflows.channelDialog;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title(conversation.name ?? "")}
      description={texts.description}
      testId="channel-workflows-dialog"
    >
      <ChannelWorkflows space={space} conversation={conversation} />
    </FormDialog>
  );
}
