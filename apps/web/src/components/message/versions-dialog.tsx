import { useEffect, useEffectEvent } from "react";
import { Area } from "@/components/layout/area";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LIMITS } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { Message, Space } from "@/types";
import { MessageVersions } from "./message-versions";

interface VersionsDialogProps {
  space: Space;
  // The person's own message, as the list has it now.
  message: Message;
  // The thread the dialog was opened in; null in the conversation's history.
  threadRootId: string | null;
  // In an archived channel the texts can be read, and the message stays as it is.
  archived: boolean;
  open: boolean;
  onClose: () => void;
  // The list the message stands in: focus goes there if what opened the dialog is gone, as after deleting a message.
  list: () => HTMLElement | null;
}

// What the person's message said before they edited it (specification 3.7). Owned by the list, not the row, so that it
// stays open while the row scrolls away. A message that is deleted meanwhile has no history any more.
export function VersionsDialog({ space, message, threadRootId, archived, open, onClose, list }: VersionsDialogProps) {
  const messages = useMessages();
  const texts = messages.versions;
  const deleted = open && message.deletedAt !== null;
  const leave = useEffectEvent(onClose);
  useEffect(() => {
    if (deleted) {
      leave();
    }
  }, [deleted]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
    >
      <DialogContent
        closeLabel={messages.common.close}
        size="xl"
        fallbackFocus={() => {
          list()?.focus({ preventScroll: true });
          return null;
        }}
        data-testid="versions-dialog"
      >
        <DialogHeader>
          <DialogTitle>{texts.title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription>{texts.description({ max: LIMITS.versionsPerMessage })}</DialogDescription>
          <Area>
            <MessageVersions
              space={space}
              message={message}
              threadRootId={threadRootId}
              archived={archived}
              onClose={onClose}
            />
          </Area>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
