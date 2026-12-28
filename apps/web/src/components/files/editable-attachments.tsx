import { File as FileIcon, ShieldAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatFileSize } from "@/lib/files";
import { useLocale, useMessages } from "@/messages";
import type { FileAttachment } from "@/types";

interface EditableAttachmentsProps {
  attachments: readonly FileAttachment[];
  // While the text is being saved, the files stay as they are.
  locked: boolean;
  // null: the person may not remove files here (anymore), the list only shows them.
  onRemove: ((file: FileAttachment) => void) | null;
}

// The files of a message in its editing field: per file its name and size, and the way to take it off the message.
export function EditableAttachments({ attachments, locked, onRemove }: EditableAttachmentsProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.files;
  if (attachments.length === 0) {
    return null;
  }
  return (
    <ul className="flex flex-wrap gap-2" aria-label={texts.editList} data-testid="message-editor-files">
      {attachments.map((file) => {
        const blocked = file.status === "blocked";
        return (
          <li
            key={file.id}
            className="flex max-w-full min-w-48 items-center gap-2 rounded-control border border-border bg-surface-raised py-1 pr-1 pl-3 data-[status=blocked]:border-danger data-[status=blocked]:bg-danger/10"
            data-testid="message-editor-file"
            data-file-id={file.id}
            data-status={file.status}
          >
            {blocked ? (
              <ShieldAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
            ) : (
              <FileIcon aria-hidden="true" className="size-4 shrink-0 text-muted" />
            )}
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-label" title={file.name}>
                {file.name}
              </span>
              <span className="text-caption text-muted">
                {blocked ? texts.blocked : formatFileSize(locale, file.size)}
              </span>
            </div>
            {onRemove !== null && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={texts.remove({ name: file.name })}
                title={texts.remove({ name: file.name })}
                className="shrink-0 text-muted hover:text-foreground"
                disabled={locked}
                onClick={() => onRemove(file)}
                data-testid="message-editor-file-remove"
              >
                <X aria-hidden="true" />
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
