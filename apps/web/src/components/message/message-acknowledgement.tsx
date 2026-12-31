import { Check, CircleCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { MessageAcknowledgement as Acknowledgement } from "@/types";
import { useUndoLeft } from "./use-undo-left";

interface MessageAcknowledgementProps {
  acknowledgement: Acknowledgement;
  // Nobody acknowledges their own message, and in an archived channel everything stays as it is.
  canAcknowledge: boolean;
  onToggle: () => void;
  // Opens the list of who has acknowledged and who has not.
  onShow: () => void;
}

// Below a message that asks to be acknowledged (specification 3.7): the button with which the person does, pressed once
// they have, and for everybody in the conversation how many have. A click by mistake can be taken back for a few minutes;
// after that the button stays pressed and says so.
export function MessageAcknowledgement({
  acknowledgement,
  canAcknowledge,
  onToggle,
  onShow,
}: MessageAcknowledgementProps) {
  const texts = useMessages().acknowledgements;
  const acknowledged = acknowledgement.acknowledged === true;
  const undoable = useUndoLeft(acknowledgement.acknowledgedAt);
  const final = acknowledged && !undoable;
  return (
    <div
      className="flex flex-wrap items-center gap-2 py-1"
      data-own-taps
      data-testid="acknowledgement"
      data-count={acknowledgement.count}
      data-acknowledged={acknowledged}
    >
      {canAcknowledge && (
        <Button
          variant="outline"
          size="sm"
          aria-pressed={acknowledged}
          // It keeps its place in the Tab order: a button that is disabled while it has focus would lose it.
          aria-disabled={final || undefined}
          title={
            final
              ? texts.final
              : acknowledged
                ? texts.undoHint({ minutes: LIMITS.acknowledgementUndoMinutes })
                : undefined
          }
          className="aria-pressed:bg-surface-raised aria-disabled:pointer-events-auto aria-disabled:opacity-100"
          onClick={() => !final && onToggle()}
          data-testid="acknowledge"
        >
          {acknowledged ? <Check aria-hidden="true" /> : <CircleCheck aria-hidden="true" />}
          {acknowledged ? texts.acknowledged : texts.acknowledge}
        </Button>
      )}
      <Button variant="ghost" size="sm" title={texts.show} onClick={onShow} data-testid="acknowledgement-count">
        {texts.count({ count: acknowledgement.count })}
      </Button>
    </div>
  );
}
