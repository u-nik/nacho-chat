import { AlarmClockOff, CalendarClock, type LucideIcon } from "lucide-react";
import { atLineStart, formatTime, formatWeekday } from "@/lib/format";
import { type ReminderKind, type ReminderTime, reminderTimes } from "@/lib/scheduling";
import { useLocale, useMessages } from "@/messages";
import type { SavedMessageMark } from "@/types";

export interface ReminderHandlers {
  // A time of the list; null takes the reminder away.
  onPick: (at: Date | null) => void;
  // The person wants to pick a day and a time of their own.
  onCustom: () => void;
}

export interface ReminderChoice {
  key: ReminderKind | "custom" | "remove";
  testId: string;
  icon: LucideIcon | null;
  label: string;
  // The time of day, where the label only says how far off it is.
  hint: string | null;
  // When it reminds; null for the other two.
  at: Date | null;
  run: () => void;
}

// What "Remind me" offers for a message, in the menus and in the sheet of a phone: the usual times, a time of one's own
// and, where a reminder is set, taking it away. The times are those as of now: the list renders when it opens.
export function useReminderChoices(
  mark: SavedMessageMark | null,
  { onPick, onCustom }: ReminderHandlers,
): ReminderChoice[] {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.saved;
  const { later } = messages.scheduled;
  const label = (time: ReminderTime, clock: string) => {
    switch (time.kind) {
      case "tomorrow":
        return later.tomorrowAt({ time: clock });
      case "monday":
        return atLineStart(locale, later.weekdayAt({ weekday: formatWeekday(locale, time.at), time: clock }));
      default:
        return texts.times[time.kind];
    }
  };
  const choices = reminderTimes(new Date()).map((time): ReminderChoice => {
    const clock = formatTime(locale, time.at.toISOString());
    return {
      key: time.kind,
      testId: "reminder-option",
      icon: null,
      label: label(time, clock),
      hint: time.kind === "tomorrow" || time.kind === "monday" ? null : clock,
      at: time.at,
      run: () => onPick(time.at),
    };
  });
  choices.push({
    key: "custom",
    testId: "reminder-custom",
    icon: CalendarClock,
    label: later.custom,
    hint: null,
    at: null,
    run: onCustom,
  });
  if (mark !== null && mark.remindAt !== null) {
    choices.push({
      key: "remove",
      testId: "reminder-remove",
      icon: AlarmClockOff,
      label: texts.removeReminder,
      hint: null,
      at: null,
      run: () => onPick(null),
    });
  }
  return choices;
}
