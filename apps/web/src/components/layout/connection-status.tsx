import { CircleCheck, CircleDashed, CircleOff } from "lucide-react";
import { useRealtimeStore } from "@/lib/realtime/store";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";

const ICONS = {
  connecting: CircleDashed,
  open: CircleCheck,
  closed: CircleOff,
};

const TONES = {
  connecting: "text-muted",
  open: "text-success",
  closed: "text-warning",
};

export function ConnectionStatus() {
  const status = useRealtimeStore((state) => state.status);
  const messages = useMessages();
  const Icon = ICONS[status];
  return (
    <p
      role="status"
      aria-live="polite"
      className={cn("flex items-center gap-2 text-caption", TONES[status])}
      data-testid="connection-status"
      data-status={status}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {messages.connection[status]}
    </p>
  );
}
