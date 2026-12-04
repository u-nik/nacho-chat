import { Button } from "@/components/ui/button";
import { describeError } from "@/lib/api/errors";
import { useMessages } from "@/messages";
import { CenteredPage } from "./centered-page";

interface ErrorViewProps {
  error: unknown;
  onRetry: () => void;
}

// Zeigt einen Fehler, der eine ganze Ansicht verhindert, mit der Referenz für den Support.
export function ErrorView({ error, onRetry }: ErrorViewProps) {
  const messages = useMessages();
  const description = describeError(error, messages.errors);
  return (
    <CenteredPage title={description.title} testId="error-view">
      {description.requestId !== "" && (
        <p className="text-caption text-muted">{messages.errorView.reference(description.requestId)}</p>
      )}
      <div>
        <Button onClick={onRetry}>{messages.errorView.retry}</Button>
      </div>
    </CenteredPage>
  );
}
