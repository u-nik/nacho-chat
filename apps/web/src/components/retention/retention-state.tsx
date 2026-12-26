import { Button } from "@/components/ui/button";
import type { KeptFor } from "@/lib/retention";
import { useMessages } from "@/messages";
import { useRetentionLine } from "./use-retention-line";

interface RetentionStateProps {
  kept: KeptFor;
  disabled: boolean;
  // null: what waits was not set here.
  onTakeBack: (() => void) | null;
  testId: string;
}

// What applies now and, while a shorter period waits, from when on that one does and, where it was set, the way to take
// it back.
export function RetentionState({ kept, disabled, onTakeBack, testId }: RetentionStateProps) {
  const texts = useMessages().retention;
  const line = useRetentionLine();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <p
        className="text-caption text-muted"
        data-testid={testId}
        data-days={kept.days ?? undefined}
        data-next-days={kept.next?.days ?? undefined}
        data-from={kept.next?.from}
      >
        {line(kept)}
      </p>
      {kept.next !== null && onTakeBack !== null && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={onTakeBack}
          data-testid={`${testId}-take-back`}
        >
          {texts.takeBack}
        </Button>
      )}
    </div>
  );
}
