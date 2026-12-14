import { Download, File as FileIcon, LoaderCircle, ShieldAlert, TriangleAlert } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { fileExtension, formatFileSize } from "@/lib/files";
import { cn } from "@/lib/utils";
import { useLocale, useMessages } from "@/messages";
import type { FileAttachment } from "@/types";
import { FileMenu } from "./file-menu";

interface AttachmentCardProps {
  file: FileAttachment;
  // Set for whoever may take the file off its message.
  onRemove: (() => void) | null;
}

// A file on a message: name, kind and size. It can be fetched only once it is cleared; until then, and for a blocked
// one, the card says in words what the reason is. The icon's slot shows the state too: a spinner while the file is
// checked, a shield for a blocked one, a warning sign for one that was not checked, each card tinted in its color.
export function AttachmentCard({ file, onRemove }: AttachmentCardProps) {
  const texts = useMessages();
  const locale = useLocale();
  const extension = fileExtension(file.name);
  const size = formatFileSize(locale, file.size);
  const blocked = file.status === "blocked";
  const waiting = file.status === "scanning" || file.status === "uploading";
  const unscanned = file.status === "released" && file.unscanned;
  return (
    <div
      className={cn(
        "flex w-80 max-w-full items-center gap-3 rounded-surface border px-3 py-2",
        blocked
          ? "border-danger bg-danger/10"
          : unscanned
            ? "border-warning bg-warning/10"
            : "border-border bg-surface",
      )}
      data-testid="attachment-card"
      data-file-id={file.id}
      data-status={file.status}
      data-unscanned={file.unscanned}
    >
      <span
        className={cn(
          "flex size-10 shrink-0 items-center justify-center rounded-control",
          blocked || unscanned ? "bg-surface" : "bg-surface-raised",
        )}
      >
        {blocked ? (
          <ShieldAlert aria-hidden="true" className="size-4 text-danger" />
        ) : unscanned ? (
          <TriangleAlert aria-hidden="true" className="size-4 text-warning" />
        ) : waiting ? (
          <LoaderCircle aria-hidden="true" className="size-4 text-muted" />
        ) : (
          <FileIcon aria-hidden="true" className="size-4 text-muted" />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-label" title={file.name} data-testid="attachment-name">
          {file.name}
        </span>
        {/* On a card tinted as a notice the whole line is `foreground`, as in the designs: `muted` would not keep 4.5:1
            on the tint in every color of one's own. */}
        <span
          className={cn(
            "flex flex-wrap items-center gap-x-2 text-caption",
            blocked || unscanned ? "text-foreground" : "text-muted",
          )}
        >
          <span>{extension === null ? size : `${extension} · ${size}`}</span>
          {waiting && (
            <span role="status" data-testid="attachment-scanning">
              {texts.files.scanning}
            </span>
          )}
          {blocked && (
            <span className="text-foreground" data-testid="attachment-blocked">
              {texts.files.blocked}
            </span>
          )}
          {unscanned && (
            <span className="text-foreground" data-testid="attachment-unscanned">
              {texts.files.unscanned}
            </span>
          )}
        </span>
      </div>
      {file.url !== null && (
        // A new tab: if the API answers with an error instead of the file, the application stays where it is.
        <a
          href={file.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${texts.files.download(file.name)} ${texts.message.newTab}`}
          title={texts.files.download(file.name)}
          className={cn(buttonVariants({ variant: "secondary", size: "icon" }), "shrink-0")}
          data-testid="attachment-download"
        >
          <Download aria-hidden="true" />
        </a>
      )}
      {onRemove !== null && <FileMenu file={file} onRemove={onRemove} />}
    </div>
  );
}
