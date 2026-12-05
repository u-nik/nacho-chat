import { CircleAlert, Info, TriangleAlert } from "lucide-react";
import { describeError, type ErrorTone, type KnownErrorCode } from "@/lib/api/errors";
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
  // Texte, die an dieser Stelle genauer sind als der Titel aus dem Katalog.
  overrides?: Partial<Record<KnownErrorCode, string>>;
}

// Fehler einer Aktion neben ihrem Auslöser: Text aus dem Fehlerkatalog und die Referenz für den Support.
export function ErrorNote({ error, testId, overrides }: ErrorNoteProps) {
  const messages = useMessages();
  const description = describeError(error, messages.errors);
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
        <p className="text-label">{overrides?.[description.code] ?? description.title}</p>
        {description.requestId !== "" && (
          <p className="text-caption text-muted">{messages.errorView.reference(description.requestId)}</p>
        )}
      </div>
    </div>
  );
}
