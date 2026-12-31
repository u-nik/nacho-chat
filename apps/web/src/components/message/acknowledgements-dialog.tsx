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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useMessages } from "@/messages";
import type { AcknowledgementState, Message } from "@/types";
import { AcknowledgementMembers } from "./acknowledgement-members";

const STATES: readonly AcknowledgementState[] = ["given", "missing"];

interface AcknowledgementsDialogProps {
  spaceId: string;
  // The message as the list has it now.
  message: Message;
  open: boolean;
  onClose: () => void;
  // The list the message stands in: focus goes there if the button that opened the dialog is gone, as after the message
  // was deleted.
  list: () => HTMLElement | null;
}

// Who has acknowledged a message and who has not, in two tabs. Everybody in the conversation sees it (specification 3.7).
// With a message that is deleted meanwhile, its acknowledgements go too.
export function AcknowledgementsDialog({ spaceId, message, open, onClose, list }: AcknowledgementsDialogProps) {
  const messages = useMessages();
  const texts = messages.acknowledgements;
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
        data-testid="acknowledgements-dialog"
      >
        <DialogHeader>
          <DialogTitle>{texts.title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription>{texts.description}</DialogDescription>
          <Area>
            <Tabs defaultValue="given" className="gap-4">
              <TabsList aria-label={texts.title} className="self-start">
                {STATES.map((state) => (
                  <TabsTrigger key={state} value={state} data-testid={`acknowledgements-tab-${state}`}>
                    {texts.tabs[state]}
                  </TabsTrigger>
                ))}
              </TabsList>
              {STATES.map((state) => (
                <TabsContent key={state} value={state}>
                  <AcknowledgementMembers spaceId={spaceId} message={message} state={state} onClose={onClose} />
                </TabsContent>
              ))}
            </Tabs>
          </Area>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
