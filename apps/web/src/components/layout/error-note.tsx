import { CircleAlert, Info, TriangleAlert } from "lucide-react";
import { describeError, type ErrorTexts, type ErrorTone } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";

const ICONS = {
  info: Info,
  warning: TriangleAlert,
  error: CircleAlert,
} satisfies Record<ErrorTone, unknown>;

const TONES: Record<ErrorTone, string> = {
  info: "border-border bg-surface-raised [&_svg]:text-muted",
  warning: "border-warning bg-warning/10 [&_svg]:text-warning",
  error: "border-danger bg-danger/10 [&_svg]:text-danger",
};

interface ErrorNoteProps {
  error: unknown;
  testId?: string;
  // Texts that are more precise at this spot than the title from the catalog.
  overrides?: ErrorTexts;
}

// Error of an action next to what triggered it: text from the error catalog and the reference for support.
export function ErrorNote({ error, testId, overrides }: ErrorNoteProps) {
  const messages = useMessages();
  const description = describeError(error, messages.errors, overrides);
  const Icon = ICONS[description.tone];
  return (
    <div
      role="alert"
      className={cn("flex items-start gap-3 rounded-control border p-3", TONES[description.tone])}
      data-testid={testId}
      data-code={description.code}
    >
      <span className="flex h-5 items-center">
        <Icon aria-hidden="true" className="size-4 shrink-0" />
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-label">{description.title}</p>
        {description.requestId !== "" && (
          <p className="text-caption text-muted">
            {messages.errorView.reference({ requestId: description.requestId })}
          </p>
        )}
      </div>
    </div>
  );
}
