import { Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { newComparison } from "@/lib/comparisons";
import { problemAt, type Variable } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowComparison as Comparison } from "@/types";
import { ComparisonFields } from "./comparison-fields";
import type { StepContext } from "./step-context";

interface ComparisonListProps {
  comparisons: readonly Comparison[];
  // The part of the record that holds the comparisons at `path.conditions`: a step that goes on only if, or a branch.
  path: string;
  available: readonly Variable[];
  context: StepContext;
  legend: string;
  hint: string;
  // What a screen reader names the rows by, and what says the list is full.
  listLabel: string;
  fullText: string;
  testId: string;
  onChange: (comparisons: Comparison[]) => void;
}

// Rows of a variable, a comparison and a value, all of which must hold; "Add condition" up to five (specification
// 3.25). A step that goes on only if has them, and so has each branch of a step branch. Removing a row passes focus to
// the row that takes its place, or to "Add condition". A row has no ID of its own: the list keeps one per row, so that a
// row keeps its fields when one above it goes.
export function ComparisonList({
  comparisons,
  path,
  available,
  context,
  legend,
  hint,
  listLabel,
  fullText,
  testId,
  onChange,
}: ComparisonListProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.condition;
  const legendId = useId();
  const [keys, setKeys] = useState<readonly string[]>(() => comparisons.map(() => crypto.randomUUID()));
  // A list that changed elsewhere (the saved record) keeps the rows it can and numbers the rest.
  const rows = comparisons.map(
    (_, index) => (keys.length === comparisons.length ? keys[index] : undefined) ?? `row-${index}`,
  );
  const full = comparisons.length >= LIMITS.conditionsPerStep;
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
    onChange(next);
  };

  return (
    <fieldset aria-labelledby={legendId} className="flex min-w-0 flex-col gap-3" data-testid={testId}>
      <div className="flex flex-col gap-1">
        <p id={legendId} className="text-label">
          {legend}
        </p>
        <p className="text-caption text-muted">{hint}</p>
      </div>
      {comparisons.length === 0 ? (
        <p className="text-caption text-muted" data-testid="condition-empty">
          {texts.empty}
        </p>
      ) : (
        <ol aria-label={listLabel} className="flex flex-col gap-3" data-testid="condition-list">
          {comparisons.map((comparison, index) => (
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
                  comparisons.map((entry, at) => (at === index ? next : entry)),
                  rows,
                )
              }
              onRemove={() => {
                set(
                  comparisons.filter((_, at) => at !== index),
                  rows.filter((_, at) => at !== index),
                );
                setFocusAt(index < comparisons.length - 1 ? index : index > 0 ? index - 1 : "add");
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
            set([...comparisons, newComparison(available)], [...rows, crypto.randomUUID()]);
            setFocusAt(comparisons.length);
          }}
          data-testid="condition-add"
        >
          <Plus aria-hidden="true" />
          {texts.add}
        </Button>
        {full && (
          <p className="text-caption text-muted" data-testid="condition-full">
            {fullText}
          </p>
        )}
      </div>
      {listError !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="condition-error" data-code={listError}>
          {listError === "too_long"
            ? fullText
            : listError === "required"
              ? texts.required
              : messages.fieldErrors[listError]}
        </p>
      )}
    </fieldset>
  );
}
