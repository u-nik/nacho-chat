import { Area } from "@/components/layout/area";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useMessages } from "@/messages";
import type { CustomEmojiRef } from "@/types";
import { ReactionMembers } from "./reaction-members";

interface ReactionsDialogProps {
  spaceId: string;
  conversationId: string;
  // The message whose reactions the dialog shows; null: closed.
  messageId: string | null;
  // The emoji of the Space the message shows (Message.customEmoji).
  customEmoji: readonly CustomEmojiRef[];
  onClose: () => void;
}

export function ReactionsDialog({ spaceId, conversationId, messageId, customEmoji, onClose }: ReactionsDialogProps) {
  const messages = useMessages();
  const texts = messages.reactions;
  return (
    <Dialog
      open={messageId !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent closeLabel={messages.common.close} size="xl" data-testid="reactions-dialog">
        <DialogHeader>
          <DialogTitle>{texts.title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription>{texts.description}</DialogDescription>
          <Area>
            {messageId !== null && (
              <ReactionMembers
                spaceId={spaceId}
                conversationId={conversationId}
                messageId={messageId}
                customEmoji={customEmoji}
              />
            )}
          </Area>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
