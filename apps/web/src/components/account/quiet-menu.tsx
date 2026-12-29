import { BellRing, CalendarClock, CirclePause } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { PAUSE_CHOICES } from "@/constants/quiet";
import { formatClock, formatUntil, timeZoneName } from "@/lib/format";
import { showOverlay } from "@/lib/overlays";
import { otherZone } from "@/lib/quiet";
import { textWith } from "@/lib/texts";
import { useLocale, useMessages } from "@/messages";
import type { QuietTimeControl } from "./use-quiet-time";

// The hour at which "tomorrow" and "Monday" end a pause (internal/quiet in the server).
const MORNING = "09:00";

// The part of the account menu about pausing the notifications: until when they are paused and the way back, or that it
// is outside the working hours, and the pauses on offer. While one runs, choosing another takes its place.
export function QuietMenu({ control }: { control: QuietTimeControl }) {
  const texts = useMessages().notify.quiet;
  const locale = useLocale();
  const { account, notice, pending } = control;
  if (!control.offered) {
    return null;
  }
  const now = new Date();
  const zone = otherZone(account, timeZoneName());
  return (
    <>
      {notice !== null && (
        <>
          <DropdownMenuLabel role="status" data-testid="quiet-notice" data-kind={notice.kind}>
            {notice.kind === "paused"
              ? texts.pausedUntil({ until: formatUntil(locale, notice.until, now) })
              : texts.outsideUntil({ until: formatUntil(locale, notice.until, now) })}
          </DropdownMenuLabel>
          {notice.kind === "paused" && (
            <DropdownMenuItem disabled={pending} onSelect={control.resume} data-testid="quiet-resume">
              <BellRing aria-hidden="true" />
              {texts.resume}
            </DropdownMenuItem>
          )}
          {notice.kind === "outside" && (
            <DropdownMenuItem disabled={pending} onSelect={control.notifyAnyway} data-testid="quiet-notify-anyway">
              <BellRing aria-hidden="true" />
              {texts.notifyAnyway}
            </DropdownMenuItem>
          )}
        </>
      )}
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={pending} data-testid="quiet-pause">
          <CirclePause aria-hidden="true" />
          {texts.pause}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent data-testid="quiet-choices">
          {PAUSE_CHOICES.map((choice) => (
            <DropdownMenuItem
              key={choice}
              onSelect={() => control.pause(choice)}
              data-testid="quiet-choice"
              data-choice={choice}
            >
              {textWith(texts.choices[choice], { morning: formatClock(locale, MORNING) })}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onSelect={() => showOverlay("pause")} data-testid="quiet-custom">
            <CalendarClock aria-hidden="true" />
            {texts.custom}
          </DropdownMenuItem>
          {/* "Tomorrow" and "Monday" go by the zone the person chose; elsewhere in the application the browser's counts. */}
          {zone !== null && <DropdownMenuLabel data-testid="quiet-zone">{texts.zone({ zone })}</DropdownMenuLabel>}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSeparator />
    </>
  );
}
