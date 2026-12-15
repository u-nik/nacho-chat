import { Plus } from "lucide-react";
import { useState } from "react";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LIMITS } from "@/constants/limits";
import { STEP_TYPES } from "@/constants/workflows";
import { moveItem, newStep, removeItem, replaceItem } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowStep } from "@/types";
import { StepCard } from "./step-card";
import type { StepContext } from "./step-context";

interface StepListProps {
  steps: readonly WorkflowStep[];
  // Where the list stands in the record, as the server names fields: `steps`; a list inside a step adds to it.
  path: string;
  onChange: (steps: WorkflowStep[]) => void;
  context: StepContext;
}

// The steps of a list in their order, each a card, and "Add step" with the kinds of step. A step's menu moves and
// removes it: the way that always works, also without a pointer. A later kind of step holds lists of its own and renders
// this list again inside its card.
export function StepList({ steps, path, onChange, context }: StepListProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.steps;
  // A step added just now opens to be filled in.
  const [added, setAdded] = useState<string | null>(null);
  const full = context.total >= LIMITS.stepsPerWorkflow;
  return (
    <FocusKeeper className="gap-4" testId="workflow-step-region">
      {steps.length === 0 ? (
        <p
          className="rounded-surface border border-dashed border-control p-6 text-center text-muted"
          data-testid="workflow-steps-empty"
        >
          {texts.empty}
        </p>
      ) : (
        <ol aria-label={texts.list} className="flex flex-col gap-3" data-testid="workflow-step-list">
          {steps.map((step, index) => (
            <StepCard
              key={step.id}
              step={step}
              index={index}
              count={steps.length}
              path={`${path}[${index}]`}
              context={context}
              initiallyOpen={step.id === added}
              onChange={(next) => onChange(replaceItem(steps, index, next))}
              onMove={(to) => onChange(moveItem(steps, index, to))}
              onRemove={() => onChange(removeItem(steps, index))}
            />
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={full}
            className={buttonVariants({ variant: "secondary" })}
            data-testid="workflow-step-add"
          >
            <Plus aria-hidden="true" />
            {texts.add}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" data-testid="workflow-step-add-content">
            {STEP_TYPES.map((type) => (
              <DropdownMenuItem
                key={type}
                onSelect={() => {
                  const step = newStep(type, crypto.randomUUID());
                  setAdded(step.id);
                  onChange([...steps, step]);
                }}
                data-testid="workflow-step-type"
                data-type={type}
              >
                {texts.type[type]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {full && (
          <p className="text-caption text-muted" data-testid="workflow-steps-full">
            {texts.limitReached(LIMITS.stepsPerWorkflow)}
          </p>
        )}
      </div>
    </FocusKeeper>
  );
}
