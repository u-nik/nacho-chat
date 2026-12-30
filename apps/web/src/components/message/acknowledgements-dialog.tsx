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
  message: Message;
  open: boolean;
  onClose: () => void;
}

// Who has acknowledged a message and who has not, in two tabs. Everybody in the conversation sees it (specification 3.7).
export function AcknowledgementsDialog({ spaceId, message, open, onClose }: AcknowledgementsDialogProps) {
  const messages = useMessages();
  const texts = messages.acknowledgements;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
    >
      <DialogContent closeLabel={messages.common.close} size="xl" data-testid="acknowledgements-dialog">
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
                  <AcknowledgementMembers spaceId={spaceId} message={message} state={state} />
                </TabsContent>
              ))}
            </Tabs>
          </Area>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
