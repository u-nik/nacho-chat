import { Paperclip } from "lucide-react";
import { useMessages } from "@/messages";

// Files that wait with a draft on another device: they go out only from there (specification 3.7).
export function FilesElsewhere({ count }: { count: number }) {
  const texts = useMessages().drafts;
  if (count === 0) {
    return null;
  }
  return (
    <p
      className="flex items-center gap-2 text-caption text-muted"
      data-testid="draft-files-elsewhere"
      data-count={count}
    >
      <Paperclip aria-hidden="true" className="size-4 shrink-0" />
      {texts.filesElsewhere({ count })}
    </p>
  );
}
