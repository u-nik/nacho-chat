import { ErrorPanel } from "@/components/layout/error-panel";
import { NavigationBar } from "@/components/layout/navigation-bar";
import { usePageTitle } from "@/components/layout/use-page-title";
import { describeError } from "@/lib/api/errors";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

interface ConversationFailedProps {
  space: Space;
  error: unknown;
  onRetry: () => void;
}

// The conversation for the URL could not be loaded. The error appears in its place and in the window title, instead of
// the title of the previous view.
export function ConversationFailed({ space, error, onRetry }: ConversationFailedProps) {
  const messages = useMessages();
  usePageTitle(describeError(error, messages.errors).title, space.name);
  return (
    <>
      <NavigationBar />
      <ErrorPanel error={error} onRetry={onRetry} />
    </>
  );
}
