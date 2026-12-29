import { CircleAlert, CircleCheck, LoaderCircle, RotateCw, ShieldAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { describeError } from "@/lib/api/errors";
import type { PendingAttachment } from "@/lib/attachments";
import { formatFileSize } from "@/lib/files";
import { useLocale, useMessages } from "@/messages";

interface PendingAttachmentsProps {
  items: readonly PendingAttachment[];
  // What is on its way no longer changes.
  locked: boolean;
  onRetry: (localId: string) => void;
  onRemove: (localId: string) => void;
}

// The files that go out with the next message: per file its name, size and how far its upload has got.
export function PendingAttachments({ items, locked, onRetry, onRemove }: PendingAttachmentsProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.files;
  if (items.length === 0) {
    return null;
  }
  return (
    <ul className="flex flex-wrap gap-2" aria-label={texts.pending} data-testid="pending-attachments">
      {items.map((item) => {
        const percent = Math.round(item.progress * 100);
        const failure =
          item.status === "failed"
            ? describeError(item.error, messages.errors, {
                unknown: texts.refusedByStore,
                limit_reached: texts.quota,
                storage_occupied: texts.occupied({ days: LIMITS.deletedFileDays }),
                rate_limited: texts.uploadsPerHour({ perHour: LIMITS.uploadsPerMemberAndHour }),
              })
            : null;
        return (
          <li
            key={item.localId}
            className="flex max-w-full min-w-48 items-center gap-2 rounded-control border border-border bg-surface-raised py-1 pr-1 pl-3 data-[status=blocked]:border-danger data-[status=failed]:border-danger data-[status=blocked]:bg-danger/10 data-[status=failed]:bg-danger/10"
            data-testid="pending-attachment"
            data-status={item.status}
            data-file-id={item.fileId ?? ""}
          >
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-label" data-testid="pending-attachment-name">
                {item.name}
              </span>
              {item.status === "uploading" && (
                <span className="flex items-center gap-1 text-caption text-muted">
                  <LoaderCircle aria-hidden="true" className="size-4 shrink-0" />
                  <span
                    role="progressbar"
                    aria-label={item.name}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                    aria-valuetext={texts.uploading({ percent })}
                  >
                    {texts.uploading({ percent })}
                  </span>
                </span>
              )}
              {item.status === "ready" && (
                <span className="flex items-center gap-1 text-caption text-muted">
                  <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-success" />
                  <span className="sr-only">{texts.uploaded}, </span>
                  {formatFileSize(locale, item.size)}
                </span>
              )}
              {item.status === "blocked" && (
                <span className="flex items-center gap-1 text-caption" data-testid="pending-attachment-blocked">
                  <ShieldAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
                  {texts.blockedPending}
                </span>
              )}
              {failure !== null && (
                <span role="alert" className="flex flex-col text-caption" data-code={failure.code}>
                  <span className="flex items-center gap-1">
                    <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
                    {texts.failed({ reason: failure.title })}
                  </span>
                  {failure.requestId !== "" && (
                    <span className="text-muted" data-testid="pending-attachment-reference">
                      {messages.errorView.reference({ requestId: failure.requestId })}
                    </span>
                  )}
                </span>
              )}
            </div>
            {item.status === "failed" && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={texts.retry}
                title={texts.retry}
                disabled={locked}
                onClick={() => onRetry(item.localId)}
                data-testid="pending-attachment-retry"
              >
                <RotateCw aria-hidden="true" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label={texts.remove({ name: item.name })}
              title={texts.remove({ name: item.name })}
              className="shrink-0 text-muted hover:text-foreground"
              disabled={locked}
              onClick={() => onRemove(item.localId)}
              data-testid="pending-attachment-remove"
            >
              <X aria-hidden="true" />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
