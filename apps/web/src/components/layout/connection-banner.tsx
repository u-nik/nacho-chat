import { CircleOff } from "lucide-react";
import { useRealtimeStore } from "@/lib/realtime/store";
import { useMessages } from "@/messages";

// Visible notice above the content while the connection is missing; ConnectionStatus announces the change. It lies on
// the shell, in the navigation's colors, which read there.
export function ConnectionBanner() {
  const closed = useRealtimeStore((state) => state.status === "closed");
  const messages = useMessages();
  if (!closed) {
    return null;
  }
  return (
    <div
      aria-hidden="true"
      className="nav-scope flex shrink-0 items-center justify-center gap-2 border-b border-warning bg-warning/10 px-4 py-2 text-caption"
      data-testid="connection-banner"
    >
      <CircleOff className="size-4 shrink-0 text-warning" />
      {messages.connection.closed}
    </div>
  );
}
