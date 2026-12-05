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
  // Wessen Status das Zeichen zeigt.
  memberId: string;
  className?: string;
}

// Das Zeichen für den Status eines Mitglieds. Form und Farbe unterscheiden: ein gefüllter Punkt für online, ein Mond für abwesend, ein leerer Kreis für offline. Das Wort dazu steht für Screenreader daneben und als Tooltip daran.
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
