import { useState } from "react";
import { FormField } from "@/components/form/form-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { LIMITS } from "@/constants/limits";
import { RETENTION_SUGGESTIONS } from "@/constants/retention";
import { FOREVER_INPUT, inputOf, type PeriodInput, SPACE_INPUT } from "@/lib/retention";
import { useMessages } from "@/messages";

const OTHER = "other";

function isWord(value: PeriodInput): boolean {
  return value === FOREVER_INPUT || value === SPACE_INPUT;
}

interface PeriodFieldProps {
  label: string;
  value: PeriodInput;
  onChange: (value: PeriodInput) => void;
  // For a channel: what the Space sets, which it can follow (null: forever). Missing for the Space itself.
  space?: number | null;
  invalid: boolean;
  testId: string;
}

// After how many days messages are deleted: the suggested periods, forever, and any other number of days, which is typed
// next to the list.
export function PeriodField({ label, value, onChange, space, invalid, testId }: PeriodFieldProps) {
  const texts = useMessages().retention;
  const listed =
    value === FOREVER_INPUT ||
    (value === SPACE_INPUT && space !== undefined) ||
    RETENTION_SUGGESTIONS.some((days) => inputOf(days) === value);
  // What was typed last, also a number the list has: another value, from the list or from outside, ends the typing.
  const [typed, setTyped] = useState<PeriodInput | null>(null);
  const other = value === typed || !listed;
  const type = (next: PeriodInput) => {
    setTyped(next);
    onChange(next);
  };
  return (
    <FormField
      label={label}
      error={invalid ? texts.invalid({ max: LIMITS.retentionMaxDays }) : null}
      errorCode={invalid ? "invalid" : null}
      testId={testId}
    >
      {(control) => (
        <div className="flex max-w-md flex-wrap items-center gap-2">
          <div className="min-w-56 flex-1">
            <NativeSelect
              {...control}
              value={other ? OTHER : value}
              onChange={(event) => {
                const next = event.target.value;
                if (next === OTHER) {
                  // The period chosen so far is where typing starts.
                  type(isWord(value) ? "" : value);
                } else {
                  setTyped(null);
                  onChange(next);
                }
              }}
              data-testid={testId}
            >
              {space !== undefined && (
                <option value={SPACE_INPUT}>
                  {space === null ? texts.asSpace.forever : texts.asSpace.days({ count: space })}
                </option>
              )}
              <option value={FOREVER_INPUT}>{texts.forever}</option>
              {RETENTION_SUGGESTIONS.map((days) => (
                <option key={days} value={inputOf(days)}>
                  {texts.after({ count: days })}
                </option>
              ))}
              <option value={OTHER}>{texts.other}</option>
            </NativeSelect>
          </div>
          {other && (
            <Input
              type="text"
              inputMode="numeric"
              value={value}
              onChange={(event) => {
                // The words of the list are no number of days, not even typed out.
                if (!isWord(event.target.value)) {
                  type(event.target.value);
                }
              }}
              aria-label={texts.days({ label })}
              aria-describedby={control["aria-describedby"]}
              aria-invalid={control["aria-invalid"]}
              maxLength={8}
              autoComplete="off"
              className="w-24"
              data-testid={`${testId}-days`}
            />
          )}
        </div>
      )}
    </FormField>
  );
}
