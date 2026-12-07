import { useMessages } from "@/messages";

// Steht, solange der Verlauf auf seine Nachrichten wartet.
export function HistoryPending() {
  const messages = useMessages();
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <p role="status" className="text-muted" data-testid="history-pending">
        {messages.loading}
      </p>
    </div>
  );
}
