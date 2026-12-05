import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { describeError } from "@/lib/api/errors";
import { useMessages } from "@/messages";

interface ErrorPanelProps {
  error: unknown;
  onRetry: () => void;
}

// Fehler eines Bereichs an Ort und Stelle, mit der Referenz für den Support und einem neuen Versuch.
export function ErrorPanel({ error, onRetry }: ErrorPanelProps) {
  const messages = useMessages();
  const description = describeError(error, messages.errors);
  return (
    <div
      role="alert"
      className="flex min-w-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
      data-testid="error-panel"
      data-code={description.code}
    >
      <TriangleAlert aria-hidden="true" className="size-6 text-warning" />
      <p className="text-label">{description.title}</p>
      {description.requestId !== "" && (
        <p className="text-caption text-muted">{messages.errorView.reference(description.requestId)}</p>
      )}
      <Button variant="secondary" size="sm" onClick={onRetry}>
        {messages.errorView.retry}
      </Button>
    </div>
  );
}
