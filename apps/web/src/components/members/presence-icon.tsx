import { Circle, Moon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { PresenceStatus } from "@/types";

const TONES = {
  online: "fill-success text-success",
  away: "text-warning",
  offline: "text-muted",
} satisfies Record<PresenceStatus, string>;

interface PresenceIconProps {
  status: PresenceStatus;
  // Whose presence the icon shows.
  memberId: string;
  className?: string;
}

// The icon for a member's presence. Shape and color differ: a filled dot for online, a moon for away, an empty circle
// for offline. The word for it sits next to it for screen readers and on it as a tooltip.
export function PresenceIcon({ status, memberId, className }: PresenceIconProps) {
  const text = useMessages().presence.status[status];
  const Icon = status === "away" ? Moon : Circle;
  return (
    <span
      className={cn("inline-flex shrink-0 items-center", className)}
      title={text}
      data-testid="presence"
      data-status={status}
      data-member-id={memberId}
    >
      <Icon aria-hidden="true" className={cn("size-3", TONES[status])} />
      <span className="sr-only">{text}</span>
    </span>
  );
}
