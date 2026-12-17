import { useId } from "react";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { LIMITS } from "@/constants/limits";
import { DELAY_UNITS } from "@/constants/workflows";
import { delayMaxAmount, problemAt } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowStep } from "@/types";
import type { StepContext } from "./step-context";

type DelayStep = Extract<WorkflowStep, { type: "delay" }>;

interface DelayFieldsProps {
  step: DelayStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
}

// "Wait": a number and a unit, from a minute to 30 days (specification 3.25). The run waits that long before the next
// step, which checks what it needs when it runs. A draft without a unit (one saved through the API) shows none chosen,
// as publishing will say.
export function DelayFields({ step, path, context, onChange }: DelayFieldsProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.delay;
  const legend = useId();
  const hint = useId();
  const error = useId();
  const unit = step.unit;
  const amountError = problemAt(context.problems, `${path}.amount`);
  const unitError = problemAt(context.problems, `${path}.unit`);
  const code = amountError ?? unitError;
  return (
    <fieldset
      aria-labelledby={legend}
      aria-describedby={code === null ? hint : `${error} ${hint}`}
      className="flex min-w-0 flex-col gap-2"
      data-testid="delay-fields"
    >
      <p id={legend} className="text-label">
        {texts.label}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={delayMaxAmount(unit ?? "minutes")}
          step={1}
          value={step.amount === undefined ? "" : String(step.amount)}
          onChange={(event) => {
            const value = event.target.value;
            const { amount: _, ...rest } = step;
            onChange(value === "" ? rest : { ...step, amount: Number(value) });
          }}
          aria-label={texts.amount}
          aria-invalid={amountError === null ? undefined : true}
          className="w-28"
          data-testid="delay-amount"
        />
        <NativeSelect
          value={unit ?? ""}
          onChange={(event) => {
            const chosen = DELAY_UNITS.find((candidate) => candidate === event.target.value);
            if (chosen !== undefined) {
              onChange({ ...step, unit: chosen });
            }
          }}
          aria-label={texts.unit}
          aria-invalid={unitError === null ? undefined : true}
          className="w-40"
          data-testid="delay-unit"
        >
          {unit === undefined && <option value="">{texts.chooseUnit}</option>}
          {DELAY_UNITS.map((option) => (
            <option key={option} value={option}>
              {texts.units[option]}
            </option>
          ))}
        </NativeSelect>
      </div>
      <p id={hint} className="text-caption text-muted">
        {texts.hint(LIMITS.delayMaxDays)}
      </p>
      {code !== null && (
        <p id={error} role="alert" className="text-caption text-danger" data-testid="delay-error" data-code={code}>
          {code === "required" ? messages.fieldErrors.required : texts.invalid(LIMITS.delayMaxDays)}
        </p>
      )}
    </fieldset>
  );
}
