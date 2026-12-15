import { CircleDashed, CircleOff, CircleSmall } from "lucide-react";
import { useRealtimeStore } from "@/lib/realtime/store";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";

const ICONS = {
  connecting: CircleDashed,
  open: CircleSmall,
  closed: CircleOff,
};

const TONES = {
  connecting: "text-muted",
  open: "text-success",
  closed: "text-warning",
};

interface ConnectionStatusProps {
  // Only the icon in a box of 32 px, the text stays for screen readers and as a tooltip: for the narrow Space rail.
  compact?: boolean;
}

export function ConnectionStatus({ compact = false }: ConnectionStatusProps) {
  const status = useRealtimeStore((state) => state.status);
  const messages = useMessages();
  const Icon = ICONS[status];
  return (
    <p
      role="status"
      aria-live="polite"
      title={compact ? messages.connection[status] : undefined}
      className={cn("flex items-center gap-2 text-caption", compact && "size-8 justify-center", TONES[status])}
      data-testid="connection-status"
      data-status={status}
    >
      {/* Connected is a filled dot, as on the designs; the other two keep their outline. */}
      <Icon aria-hidden="true" className={cn("size-4 shrink-0", status === "open" && "fill-current")} />
      <span className={cn(compact && "sr-only")}>{messages.connection[status]}</span>
    </p>
  );
}
