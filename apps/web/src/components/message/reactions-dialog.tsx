import { Area } from "@/components/layout/area";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useMessages } from "@/messages";
import { ReactionMembers } from "./reaction-members";

interface ReactionsDialogProps {
  spaceId: string;
  conversationId: string;
  // Die Nachricht, deren Reactions der Dialog zeigt; null: geschlossen.
  messageId: string | null;
  onClose: () => void;
}

export function ReactionsDialog({ spaceId, conversationId, messageId, onClose }: ReactionsDialogProps) {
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
      <DialogContent closeLabel={messages.common.close} data-testid="reactions-dialog">
        <DialogHeader>
          <DialogTitle>{texts.title}</DialogTitle>
          <DialogDescription>{texts.description}</DialogDescription>
        </DialogHeader>
        <Area>
          {messageId !== null && (
            <ReactionMembers spaceId={spaceId} conversationId={conversationId} messageId={messageId} />
          )}
        </Area>
      </DialogContent>
    </Dialog>
  );
}
