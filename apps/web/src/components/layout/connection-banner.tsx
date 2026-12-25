import { CircleOff } from "lucide-react";
import { useRealtimeStore } from "@/lib/realtime/store";
import { useMessages } from "@/messages";

// Notice above the content while the connection is missing, the only sign of the connection's state: while it is up,
// nothing says so. The live region around it always stands in the page, because screen readers announce only what
// changes in a region they already know. It lies on the shell, in the navigation's colors, which read there.
export function ConnectionBanner() {
  const status = useRealtimeStore((state) => state.status);
  const messages = useMessages();
  return (
    <div role="status" aria-live="polite" className="shrink-0" data-testid="connection-status" data-status={status}>
      {status === "closed" && (
        <p
          className="nav-scope flex items-center justify-center gap-2 border-b border-warning bg-warning/10 px-4 py-2 text-caption"
          data-testid="connection-banner"
        >
          <CircleOff aria-hidden="true" className="size-4 shrink-0 text-warning" />
          {messages.connection.closed}
        </p>
      )}
    </div>
  );
}
