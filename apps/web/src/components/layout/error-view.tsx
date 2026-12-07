import { describeError } from "@/lib/api/errors";
import { useMessages } from "@/messages";
import { ErrorPanel } from "./error-panel";
import { usePageTitle } from "./use-page-title";

// An error in place of a whole view: it replaces only the content and sets the window title.
export function ErrorView({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const messages = useMessages();
  usePageTitle(describeError(error, messages.errors).title);
  return (
    <main className="flex min-w-0 flex-1 bg-surface">
      <ErrorPanel error={error} onRetry={onRetry} />
    </main>
  );
}
