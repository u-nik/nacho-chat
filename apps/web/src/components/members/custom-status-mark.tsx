import { useState } from "react";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { CustomStatus } from "@/types";
import { CustomStatusDetails } from "./custom-status-details";
import { CustomStatusEmoji } from "./custom-status-emoji";
import { type CustomStatusView, useCustomStatus } from "./use-custom-status";

interface CustomStatusMarkProps {
  // Missing from a pod of the previous release; then there is none.
  status: CustomStatus | null | undefined;
  // The text next to the emoji, as far as there is room.
  withText?: boolean;
  className?: string;
}

// The status a member gave themselves, next to their name: its emoji, and in a tooltip the text and the end. The tooltip
// opens on hover, with keyboard focus and on a tap. Not inside a link or an option of a list, which hold no control of
// their own.
export function CustomStatusMark({ status, ...props }: CustomStatusMarkProps) {
  const view = useCustomStatus(status);
  return view === null ? null : <ShownStatusMark view={view} {...props} />;
}

// There only as long as the status: the next one does not start with an open tooltip.
function ShownStatusMark({
  view,
  withText = false,
  className,
}: Omit<CustomStatusMarkProps, "status"> & { view: CustomStatusView }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          // The name holds what the tooltip says: read out once.
          aria-label={view.label}
          aria-describedby={undefined}
          className={cn(
            "touch-target inline-flex shrink-0 cursor-default items-center gap-1 rounded-control text-label font-normal",
            withText && "min-w-0 shrink",
            className,
          )}
          // A click opens it, it does not close it again: a finger knows no hover.
          onClick={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
          data-testid="custom-status"
          data-emoji={view.status.emoji}
          data-text={view.status.text}
        >
          <CustomStatusEmoji emoji={view.status.emoji} customEmoji={view.status.customEmoji} />
          {withText && view.status.text !== "" && (
            <span className="truncate text-caption text-muted">{view.status.text}</span>
          )}
        </button>
      </TooltipTrigger>
      <CustomStatusDetails view={view} />
    </Tooltip>
  );
}
