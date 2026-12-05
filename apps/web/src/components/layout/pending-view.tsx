import { useMessages } from "@/messages";
import { usePageTitle } from "./use-page-title";

// Steht, solange eine Route auf ihre Daten wartet, etwa beim Start auf den Account.
export function PendingView() {
  const messages = useMessages();
  // Solange nichts steht, trägt das Fenster nur den Namen der Anwendung, nicht den Titel der vorigen Ansicht.
  usePageTitle();
  return (
    <main className="flex min-w-0 flex-1 items-center justify-center p-6">
      <p role="status" className="text-muted" data-testid="pending">
        {messages.loading}
      </p>
    </main>
  );
}
