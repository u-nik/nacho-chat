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
  // At the corner of an avatar: a disc of 14 px in `surface` with a mark of 10 px (DESIGN.md, Spacing and sizes). The
  // caller places it.
  badge?: boolean;
  className?: string;
}

// The mark on the disc at an avatar's corner: a filled dot for online, a filled moon for away, a ring with a heavy
// stroke for offline.
function BadgeMark({ status }: { status: PresenceStatus }) {
  if (status === "away") {
    return <Moon aria-hidden="true" className="size-2.5 fill-current text-warning" />;
  }
  return (
    <span
      aria-hidden="true"
      className={cn("size-2 rounded-full", status === "online" ? "bg-success" : "border-2 border-muted")}
    />
  );
}

// The icon for a member's presence. Shape and color differ: a filled dot for online, a moon for away, an empty circle
// for offline. The word for it sits next to it for screen readers and on it as a tooltip.
export function PresenceIcon({ status, memberId, badge = false, className }: PresenceIconProps) {
  const text = useMessages().presence.status[status];
  const Icon = status === "away" ? Moon : Circle;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center",
        badge && "size-3.5 justify-center rounded-full bg-surface",
        className,
      )}
      title={text}
      data-testid="presence"
      data-status={status}
      data-member-id={memberId}
    >
      {badge ? <BadgeMark status={status} /> : <Icon aria-hidden="true" className={cn("size-3", TONES[status])} />}
      <span className="sr-only">{text}</span>
    </span>
  );
}
