import { useMessages } from "@/messages";

// Steht, solange eine Route auf ihre Daten wartet, etwa beim Start auf den Account.
export function PendingView() {
  const messages = useMessages();
  return (
    <main className="flex min-w-0 flex-1 items-center justify-center p-6">
      <p role="status" className="text-muted" data-testid="pending">
        {messages.loading}
      </p>
    </main>
  );
}
