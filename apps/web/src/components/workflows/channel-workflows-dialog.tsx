import { FormDialog } from "@/components/form/form-dialog";
import { FocusKeeper } from "@/components/layout/focus-keeper";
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
      title={texts.title({ name: conversation.name ?? "" })}
      description={texts.description}
      size="xl"
      testId="channel-workflows-dialog"
    >
      {/* Switching off takes the row with the focused button away: focus goes to the same button of the next row. */}
      <FocusKeeper testId="channel-workflows-region">
        <ChannelWorkflows space={space} conversation={conversation} />
      </FocusKeeper>
    </FormDialog>
  );
}
