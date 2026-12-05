import { ErrorPanel } from "@/components/layout/error-panel";
import { usePageTitle } from "@/components/layout/use-page-title";
import { describeError } from "@/lib/api/errors";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

interface ConversationFailedProps {
  space: Space;
  error: unknown;
  onRetry: () => void;
}

// Die Konversation zur Adresse ließ sich nicht laden. Der Fehler steht an ihrer Stelle und im Titel des Fensters, nicht mehr der Titel der Ansicht davor.
export function ConversationFailed({ space, error, onRetry }: ConversationFailedProps) {
  const messages = useMessages();
  usePageTitle(describeError(error, messages.errors).title, space.name);
  return <ErrorPanel error={error} onRetry={onRetry} />;
}
