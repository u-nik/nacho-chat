import { Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { newComparison } from "@/lib/comparisons";
import { problemAt, variablesAt } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowStep } from "@/types";
import { ComparisonFields } from "./comparison-fields";
import type { StepContext } from "./step-context";

type ConditionStep = Extract<WorkflowStep, { type: "condition" }>;
type Comparison = NonNullable<ConditionStep["conditions"]>[number];

interface ConditionFieldsProps {
  step: ConditionStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
}

// "Continue only if": rows of a variable, a comparison and a value, all of which must hold; "Add condition" up to five
// (specification 3.25). Removing a row passes focus to the row that takes its place, or to "Add condition". A row has
// no ID of its own: the list keeps one per row, so that a row keeps its fields when one above it goes.
export function ConditionFields({ step, path, context, onChange }: ConditionFieldsProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.condition;
  const legend = useId();
  const conditions = step.conditions ?? [];
  const available = variablesAt(context.trigger, context.root, step.id);
  const [keys, setKeys] = useState<readonly string[]>(() => conditions.map(() => crypto.randomUUID()));
  // A list that changed elsewhere (the saved record) keeps the rows it can and numbers the rest.
  const rows = conditions.map(
    (_, index) => (keys.length === conditions.length ? keys[index] : undefined) ?? `row-${index}`,
  );
  const full = conditions.length >= LIMITS.conditionsPerStep;
  const listError = problemAt(context.problems, `${path}.conditions`);
  const firsts = useRef<(HTMLSelectElement | null)[]>([]);
  const addButton = useRef<HTMLButtonElement>(null);
  // Where focus goes once the list has its new rows: a row by its place, or the button that adds one.
  const [focusAt, setFocusAt] = useState<number | "add" | null>(null);

  useEffect(() => {
    if (focusAt === null) {
      return;
    }
    if (focusAt === "add") {
      addButton.current?.focus();
    } else {
      firsts.current[focusAt]?.focus();
    }
    setFocusAt(null);
  }, [focusAt]);

  const set = (next: Comparison[], nextKeys: readonly string[]) => {
    setKeys(nextKeys);
    onChange({ ...step, conditions: next });
  };

  return (
    <fieldset aria-labelledby={legend} className="flex min-w-0 flex-col gap-3" data-testid="condition-fields">
      <div className="flex flex-col gap-1">
        <p id={legend} className="text-label">
          {texts.label}
        </p>
        <p className="text-caption text-muted">{texts.hint(LIMITS.conditionsPerStep)}</p>
      </div>
      {conditions.length === 0 ? (
        <p className="text-caption text-muted" data-testid="condition-empty">
          {texts.empty}
        </p>
      ) : (
        <ol aria-label={texts.list} className="flex flex-col gap-3" data-testid="condition-list">
          {conditions.map((comparison, index) => (
            <ComparisonFields
              key={rows[index]}
              comparison={comparison}
              index={index}
              path={`${path}.conditions[${index}]`}
              available={available}
              context={context}
              firstRef={(element) => {
                firsts.current[index] = element;
              }}
              onChange={(next) =>
                set(
                  conditions.map((entry, at) => (at === index ? next : entry)),
                  rows,
                )
              }
              onRemove={() => {
                set(
                  conditions.filter((_, at) => at !== index),
                  rows.filter((_, at) => at !== index),
                );
                setFocusAt(index < conditions.length - 1 ? index : index > 0 ? index - 1 : "add");
              }}
            />
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          ref={addButton}
          variant="secondary"
          size="sm"
          disabled={full}
          onClick={() => {
            set([...conditions, newComparison(available)], [...rows, crypto.randomUUID()]);
            setFocusAt(conditions.length);
          }}
          data-testid="condition-add"
        >
          <Plus aria-hidden="true" />
          {texts.add}
        </Button>
        {full && (
          <p className="text-caption text-muted" data-testid="condition-full">
            {texts.full(LIMITS.conditionsPerStep)}
          </p>
        )}
      </div>
      {listError !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="condition-error" data-code={listError}>
          {listError === "too_long"
            ? texts.full(LIMITS.conditionsPerStep)
            : listError === "required"
              ? texts.required
              : messages.fieldErrors[listError]}
        </p>
      )}
    </fieldset>
  );
}
