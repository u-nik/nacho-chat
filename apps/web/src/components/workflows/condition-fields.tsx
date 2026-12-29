import { LIMITS } from "@/constants/limits";
import { variablesAt } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowStep } from "@/types";
import { ComparisonList } from "./comparison-list";
import type { StepContext } from "./step-context";

type ConditionStep = Extract<WorkflowStep, { type: "condition" }>;

interface ConditionFieldsProps {
  step: ConditionStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
}

// "Continue only if": the comparisons, all of which must hold, or the run stops here (specification 3.25).
export function ConditionFields({ step, path, context, onChange }: ConditionFieldsProps) {
  const texts = useMessages().workflows.editor.condition;
  return (
    <ComparisonList
      comparisons={step.conditions ?? []}
      path={path}
      available={variablesAt(context.trigger, context.root, step.id)}
      context={context}
      legend={texts.label}
      hint={texts.hint({ max: LIMITS.conditionsPerStep })}
      listLabel={texts.list}
      fullText={texts.full({ max: LIMITS.conditionsPerStep })}
      testId="condition-fields"
      onChange={(conditions) => onChange({ ...step, conditions })}
    />
  );
}
