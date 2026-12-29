import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Conversation, Message, Space } from "@/types";
import { ForwardForm } from "./forward-form";

interface ForwardDialogProps {
  space: Space;
  // The conversation the message is in.
  conversation: Conversation;
  // The message to forward, as the list has it now.
  message: Message;
  open: boolean;
  onClose: () => void;
  // The list the message stands in: focus goes there if the message's own menu is gone.
  list: () => HTMLElement | null;
}

// Forwarding a message (specification 3.32). Owned by the list, not the row, so that it stays open while the row
// scrolls away.
export function ForwardDialog({ space, conversation, message, open, onClose, list }: ForwardDialogProps) {
  const texts = useMessages().forward;
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      title={texts.title}
      description={texts.description}
      size="xl"
      testId="forward-dialog"
      fallbackFocus={list}
    >
      <ForwardForm space={space} conversation={conversation} message={message} />
    </FormDialog>
  );
}
