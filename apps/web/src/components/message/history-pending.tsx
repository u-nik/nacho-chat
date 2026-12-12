import { LoadingLines } from "@/components/layout/loading-lines";
import { useMessages } from "@/messages";

// Shown while the history is waiting for its messages.
export function HistoryPending() {
  const messages = useMessages();
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-4 py-4 md:px-6">
      <LoadingLines label={messages.loading} testId="history-pending" rows={4} avatar="md" />
    </div>
  );
}
