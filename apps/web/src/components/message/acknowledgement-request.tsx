import { CircleCheck } from "lucide-react";
import { useMessages } from "@/messages";

// On a message that has not been sent yet: it will ask everybody in the conversation to acknowledge it.
export function AcknowledgementRequest() {
  const texts = useMessages().priority;
  return (
    <span className="flex min-w-0 items-center gap-1 text-caption text-muted" data-testid="acknowledgement-requested">
      <CircleCheck aria-hidden="true" className="size-4 shrink-0" />
      <span className="truncate">{texts.requested}</span>
    </span>
  );
}
