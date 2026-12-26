import { TooltipContent } from "@/components/ui/tooltip";
import { CustomStatusEmoji } from "./custom-status-emoji";
import type { CustomStatusView } from "./use-custom-status";

// The tooltip with the whole status: emoji, text and until when.
export function CustomStatusDetails({ view }: { view: CustomStatusView }) {
  const { status, until } = view;
  return (
    <TooltipContent className="flex items-baseline gap-2" data-testid="custom-status-details">
      <CustomStatusEmoji emoji={status.emoji} customEmoji={status.customEmoji} />
      <span className="flex min-w-0 flex-col">
        {status.text !== "" && <span className="break-words">{status.text}</span>}
        {until !== null && <span className="text-caption text-muted">{until}</span>}
      </span>
    </TooltipContent>
  );
}
