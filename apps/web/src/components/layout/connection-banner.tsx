import { CircleOff } from "lucide-react";
import { useRealtimeStore } from "@/lib/realtime/store";
import { useMessages } from "@/messages";
import { Bar } from "./bar";

// Notice above the content while the connection is missing, the only sign of the connection's state: while it is up,
// nothing says so. The live region around it always stands in the page, because screen readers announce only what
// changes in a region they already know. While it is empty, it takes up no space.
export function ConnectionBanner() {
  const status = useRealtimeStore((state) => state.status);
  const messages = useMessages();
  return (
    <div role="status" aria-live="polite" className="shrink-0" data-testid="connection-status" data-status={status}>
      {status === "closed" && (
        <Bar icon={CircleOff} tone="warning" data-testid="connection-banner">
          <p className="min-w-0 flex-1 text-caption">{messages.connection.closed}</p>
        </Bar>
      )}
    </div>
  );
}
