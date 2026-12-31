import { Timer, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { BACKUP_MAX_DAYS } from "@/constants/retention";
import { READABLE_NAMES, type ReadableSeconds } from "@/constants/self-deleting";
import { useMessages } from "@/messages";

interface SelfDeletingNoticeProps {
  // The field is described by it.
  id: string;
  seconds: ReadableSeconds;
  disabled: boolean;
  onTurnOff: () => void;
}

// Above the field while the next message deletes itself: for how long it can be read, and what that does not promise.
export function SelfDeletingNotice({ id, seconds, disabled, onTurnOff }: SelfDeletingNoticeProps) {
  const texts = useMessages().selfDeleting;
  return (
    <div className="flex items-start gap-2 py-1 ps-2" data-testid="composer-self-deleting-notice">
      <span className="flex h-5 items-center">
        <Timer aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </span>
      <div id={id} className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-label">{texts.sending[READABLE_NAMES[seconds]]}</p>
        <p className="text-caption text-muted">
          {texts.promise({ days: LIMITS.selfDeletingDays, backupDays: BACKUP_MAX_DAYS })}
        </p>
      </div>
      <Button
        variant="ghost"
        size="icon"
        aria-label={texts.ordinary}
        title={texts.ordinary}
        disabled={disabled}
        className="shrink-0 text-muted hover:text-foreground"
        // A tap keeps focus in the field, and with it the on-screen keyboard.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onTurnOff}
        data-testid="composer-self-deleting-off"
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
