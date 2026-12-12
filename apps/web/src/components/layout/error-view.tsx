import { describeError } from "@/lib/api/errors";
import { useMessages } from "@/messages";
import { ErrorPanel } from "./error-panel";
import { NavigationBar } from "./navigation-bar";
import { usePageTitle } from "./use-page-title";

// An error in place of a whole view: it replaces only the content and sets the window title.
export function ErrorView({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const messages = useMessages();
  usePageTitle(describeError(error, messages.errors).title);
  return (
    <main className="panel flex min-w-0 flex-1 flex-col overflow-hidden">
      <NavigationBar />
      <ErrorPanel error={error} onRetry={onRetry} />
    </main>
  );
}
