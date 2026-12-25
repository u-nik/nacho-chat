import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { WEEKDAYS } from "@/constants/workflows";
import { withWeekday } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Schema } from "@/types";

type Weekday = Schema<"Weekday">;

interface WeekdayFieldProps {
  label: string;
  weekdays: readonly Weekday[];
  onChange: (weekdays: Weekday[]) => void;
  error: string | null;
  errorCode: string | null;
  // The boxes carry it, the group with the suffix `s`, and the error message with `s-error`.
  testId: string;
}

// The days of a week, each to be picked or not, Monday first.
export function WeekdayField({ label, weekdays, onChange, error, errorCode, testId }: WeekdayFieldProps) {
  const names = useMessages().workflows.editor.trigger.weekday;
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <fieldset
      aria-labelledby={id}
      aria-describedby={error === null ? undefined : errorId}
      className="flex min-w-0 flex-col gap-2"
      data-testid={`${testId}s`}
    >
      <p id={id} className="text-label">
        {label}
      </p>
      {/* On a touch screen each row is a touch target high, so that the areas of two wrapped rows do not overlap. */}
      <ul className="flex flex-wrap gap-x-6 gap-y-2">
        {WEEKDAYS.map((day) => (
          <li key={day} className="flex items-center gap-2 pointer-coarse:min-h-touch">
            <Checkbox
              id={`${id}-${day}`}
              checked={weekdays.includes(day)}
              onCheckedChange={(checked) => onChange(withWeekday(weekdays, day, checked === true))}
              data-testid={testId}
              data-day={day}
            />
            <Label htmlFor={`${id}-${day}`}>{names[day]}</Label>
          </li>
        ))}
      </ul>
      {error !== null && (
        <p
          id={errorId}
          role="alert"
          className="text-caption text-danger"
          data-testid={`${testId}s-error`}
          data-code={errorCode ?? undefined}
        >
          {error}
        </p>
      )}
    </fieldset>
  );
}
