import { TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { formatFileSize } from "@/lib/files";
import { useLocale, useMessages } from "@/messages";
import type { ShownRefusal } from "./use-attachments";

interface RefusedFilesProps {
  refused: readonly ShownRefusal[];
  onDismiss: () => void;
}

// What the composer did not accept, with the reason per file.
export function RefusedFiles({ refused, onDismiss }: RefusedFilesProps) {
  const texts = useMessages().files;
  const locale = useLocale();
  if (refused.length === 0) {
    return null;
  }
  const limit = formatFileSize(locale, LIMITS.fileSize);
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-control border border-warning bg-warning/10 p-3"
      data-testid="refused-files"
    >
      <span className="flex h-5 items-center">
        <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" />
      </span>
      <ul className="flex min-w-0 flex-1 flex-col gap-1 text-caption">
        {refused.map((entry) => (
          <li key={entry.id} className="break-words" data-reason={entry.reason}>
            {entry.reason === "too_large"
              ? texts.refused.too_large({ name: entry.name, limit })
              : entry.reason === "too_many"
                ? texts.refused.too_many({ name: entry.name, limit: LIMITS.attachmentsPerMessage })
                : entry.reason === "text_only"
                  ? texts.refused.text_only({ name: entry.name })
                  : texts.refused.empty({ name: entry.name })}
          </li>
        ))}
      </ul>
      <Button
        variant="ghost"
        size="icon"
        aria-label={texts.dismiss}
        title={texts.dismiss}
        className="shrink-0 text-muted hover:text-foreground"
        onClick={onDismiss}
        data-testid="refused-files-dismiss"
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
