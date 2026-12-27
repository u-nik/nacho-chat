import { Bookmark } from "lucide-react";
import { formatDue } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";
import type { SavedMessageMark } from "@/types";

// The mark on a message the person saved for later, with its reminder. Nobody else sees it.
export function SavedMark({ mark }: { mark: SavedMessageMark }) {
  const texts = useMessages().saved.mark;
  const locale = useLocale();
  const when = mark.remindAt === null ? null : formatDue(locale, mark.remindAt, new Date());
  let text = texts.saved;
  if (when !== null) {
    text = mark.due ? texts.due({ when }) : texts.reminder({ when });
  }
  return (
    <p
      className="flex min-w-0 items-center gap-1 text-caption text-muted"
      data-testid="message-saved"
      data-remind-at={mark.remindAt ?? undefined}
      data-due={mark.due}
    >
      <Bookmark aria-hidden="true" className="size-3 shrink-0" />
      <span className="truncate">{text}</span>
    </p>
  );
}
