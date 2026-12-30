import { X } from "lucide-react";
import { AcknowledgementRequest } from "@/components/message/acknowledgement-request";
import { PriorityMark } from "@/components/message/priority-mark";
import { Button } from "@/components/ui/button";
import type { MessageMarks } from "@/lib/priority";
import { useMessages } from "@/messages";

interface ChosenMarksProps {
  marks: MessageMarks;
  disabled: boolean;
  onClear: () => void;
}

// What the next message is marked with, above the field until it is sent, and the button that takes it away.
export function ChosenMarks({ marks, disabled, onClear }: ChosenMarksProps) {
  const texts = useMessages().priority;
  return (
    <div className="flex min-w-0 items-center gap-2 px-2 pt-1" data-testid="composer-marks">
      <PriorityMark priority={marks.priority} />
      {marks.acknowledgementRequested && <AcknowledgementRequest />}
      <Button
        variant="ghost"
        size="icon"
        aria-label={texts.clear}
        title={texts.clear}
        disabled={disabled}
        className="ms-auto text-muted hover:text-foreground"
        // Focus, and on a phone the keyboard, stays in the field.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClear}
        data-testid="composer-marks-clear"
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
