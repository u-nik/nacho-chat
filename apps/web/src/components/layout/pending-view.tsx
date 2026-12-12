import { useMessages } from "@/messages";
import { NavigationBar } from "./navigation-bar";
import { usePageTitle } from "./use-page-title";

// Shown while a route is waiting for its data, for example for the account on startup.
export function PendingView() {
  const messages = useMessages();
  // As long as nothing is shown, the window carries only the application's name, not the title of the previous view.
  usePageTitle();
  return (
    <main className="panel flex min-w-0 flex-1 flex-col overflow-hidden">
      <NavigationBar />
      <div className="flex flex-1 items-center justify-center p-6">
        <p role="status" className="text-muted" data-testid="pending">
          {messages.loading}
        </p>
      </div>
    </main>
  );
}
