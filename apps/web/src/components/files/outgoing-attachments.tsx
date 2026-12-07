import { Paperclip } from "lucide-react";
import type { OutgoingAttachment } from "@/lib/attachments";
import { formatFileSize } from "@/lib/files";
import { useLocale, useMessages } from "@/messages";

interface OutgoingAttachmentsProps {
  attachments: readonly OutgoingAttachment[];
}

// Die Dateien einer Nachricht, die unterwegs ist: nur Name und Größe. Wie sie aussehen, weiß erst die Antwort des Servers.
export function OutgoingAttachments({ attachments }: OutgoingAttachmentsProps) {
  const texts = useMessages().files;
  const locale = useLocale();
  if (attachments.length === 0) {
    return null;
  }
  return (
    <ul className="flex flex-col gap-1" aria-label={texts.list}>
      {attachments.map((file) => (
        <li key={file.id} className="flex min-w-0 items-center gap-1 text-caption text-muted">
          <Paperclip aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">{file.name}</span>
          <span className="shrink-0">· {formatFileSize(locale, file.size)}</span>
        </li>
      ))}
    </ul>
  );
}
