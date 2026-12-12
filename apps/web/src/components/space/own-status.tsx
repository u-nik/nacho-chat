import { useId } from "react";
import { PresenceIcon } from "@/components/members/presence-icon";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useSetAway } from "./use-set-away";

// The person's own presence in this Space, as a toggle between active and away by hand. What is shown is the person's
// own setting, not the presence the server currently holds: whoever clicks here is present.
export function OwnStatus({ space }: { space: Space }) {
  const texts = useMessages().presence.own;
  const { setAway, pending } = useSetAway(space);
  const { away, memberId } = space.membership;
  const current = away ? texts.away : texts.active;
  const hint = away ? texts.awayHint : texts.activeHint;
  const hintId = useId();
  return (
    <button
      type="button"
      aria-label={texts.toggle(current, away ? texts.active : texts.away)}
      aria-describedby={hintId}
      // A second click while the first is under way would only undo it; unlike `disabled`, focus stays.
      aria-disabled={pending || undefined}
      title={hint}
      className="inline-flex min-w-0 items-center gap-1 rounded-control text-caption text-muted transition-colors hover:text-foreground aria-disabled:opacity-50 pointer-coarse:min-h-touch"
      onClick={() => !pending && setAway(!away)}
      data-testid="own-status"
      data-away={away}
    >
      <PresenceIcon status={away ? "away" : "online"} memberId={memberId} />
      <span className="truncate">{current}</span>
      <span id={hintId} className="sr-only">
        {hint}
      </span>
    </button>
  );
}
