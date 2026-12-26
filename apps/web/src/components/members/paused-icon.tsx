import { CirclePause } from "lucide-react";
import { useMessages } from "@/messages";

// The mark of somebody whose notifications are paused, next to their name or their status. The word for it sits next to
// it for screen readers and on it as a tooltip.
export function PausedIcon() {
  const text = useMessages().presence.paused;
  return (
    <span className="inline-flex shrink-0 items-center text-muted" title={text} data-testid="notifications-paused">
      <CirclePause aria-hidden="true" className="size-4" />
      <span className="sr-only">{text}</span>
    </span>
  );
}
