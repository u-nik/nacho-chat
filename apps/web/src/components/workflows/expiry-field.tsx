import { FormField } from "@/components/form/form-field";
import { NativeSelect } from "@/components/ui/native-select";
import { LIMITS } from "@/constants/limits";
import { BUTTON_EXPIRY_HOURS } from "@/constants/workflows";
import { problemAt } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowStep } from "@/types";
import type { AnsweredStep, StepContext } from "./step-context";

interface ExpiryFieldProps {
  step: AnsweredStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
  hint: string;
}

// How long the buttons or the form of a step stay open, from one hour to 30 days.
export function ExpiryField({ step, path, context, onChange, hint }: ExpiryFieldProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.sendButtons;
  const hoursError = problemAt(context.problems, `${path}.expiresInHours`);
  const hours = step.expiresInHours ?? LIMITS.buttonsDefaultHours;
  const offered = BUTTON_EXPIRY_HOURS.includes(hours) ? BUTTON_EXPIRY_HOURS : [...BUTTON_EXPIRY_HOURS, hours];
  return (
    <FormField
      label={texts.expiry}
      hint={hint}
      error={
        hoursError === null ? null : hoursError === "invalid" ? texts.expiryInvalid : messages.fieldErrors[hoursError]
      }
      errorCode={hoursError}
      testId="step-expiry"
    >
      {(control) => (
        <div className="max-w-xs">
          <NativeSelect
            {...control}
            value={String(hours)}
            onChange={(event) => onChange({ ...step, expiresInHours: Number(event.target.value) })}
            data-testid="step-expiry"
          >
            {offered.map((option) => (
              <option key={option} value={String(option)}>
                {option % 24 === 0 ? texts.days({ days: option / 24 }) : texts.hours({ hours: option })}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}
    </FormField>
  );
}
