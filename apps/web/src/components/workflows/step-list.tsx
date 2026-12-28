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
import { publicConfig } from "@/lib/public-config";
import { cn } from "@/lib/utils";
import { holdsGap } from "@/lib/workflow-files";
import { moveItem, newStep, offeredStepTypes, stepNotAllowed, variablesAt, webRequests } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowStep } from "@/types";
import { StepCard } from "./step-card";
import type { StepContext } from "./step-context";

interface StepListProps {
  steps: readonly WorkflowStep[];
  // Where the list stands in the record, as the server names fields: `steps`; a list inside a step adds to it.
  path: string;
  // How deep the list stands: 0 for the list of the workflow, one more for each step branch around it.
  level: number;
  // What a screen reader calls the list; the list of the workflow is "Steps".
  label?: string;
  // Changes the list as it stands when the change happens, not as it was rendered: a confirmation takes its time, and
  // the form may meanwhile follow a newer record.
  onChange: (edit: (steps: readonly WorkflowStep[]) => WorkflowStep[]) => void;
  context: StepContext;
}

// The steps of a list in their order, each a card, and "Add step" with the kinds of step; one the trigger or the depth of
// the list does not take is offered disabled, with the reason. A step's menu moves and removes it: the way that always
// works, also without a pointer. A step branch holds lists of its own and renders this list again inside its card.
export function StepList({ steps, path, level, label, onChange, context }: StepListProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.steps;
  // A step added just now opens to be filled in.
  const [added, setAdded] = useState<string | null>(null);
  const full = context.total >= LIMITS.stepsPerWorkflow;
  const requestsFull =
    publicConfig.outboundIntegrations && webRequests(context.root).length >= LIMITS.webRequestStepsPerWorkflow;
  const nested = level > 0;
  return (
    <FocusKeeper className={nested ? "gap-3" : "gap-4"} testId="workflow-step-region">
      {steps.length === 0 ? (
        <p
          className={cn(
            "rounded-surface border border-dashed border-control text-center text-muted",
            nested ? "p-3 text-caption" : "p-6",
          )}
          data-testid="workflow-steps-empty"
        >
          {nested ? texts.emptyList : texts.empty}
        </p>
      ) : (
        <ol
          aria-label={label ?? texts.list}
          className="flex flex-col gap-3"
          data-testid="workflow-step-list"
          data-level={level}
        >
          {steps.map((step, index) => (
            <StepCard
              key={step.id}
              step={step}
              index={index}
              count={steps.length}
              path={`${path}[${index}]`}
              level={level}
              context={context}
              initiallyOpen={step.id === added || holdsGap(context.gaps, `${path}[${index}]`)}
              onChange={(next) => onChange((list) => list.map((entry) => (entry.id === next.id ? next : entry)))}
              onEdit={(edit) => onChange((list) => list.map((entry) => (entry.id === step.id ? edit(entry) : entry)))}
              onMove={(offset) =>
                onChange((list) => {
                  const from = list.findIndex((entry) => entry.id === step.id);
                  return moveItem(list, from, from + offset);
                })
              }
              onRemove={() => onChange((list) => list.filter((entry) => entry.id !== step.id))}
            />
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={full}
            className={buttonVariants({ variant: "secondary", size: nested ? "sm" : "md" })}
            data-testid="workflow-step-add"
            data-level={level}
          >
            <Plus aria-hidden="true" />
            {texts.add}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" data-testid="workflow-step-add-content">
            {offeredStepTypes(STEP_TYPES, context.root, publicConfig.outboundIntegrations).map(({ type, full }) => {
              const reason = stepNotAllowed(type, context.trigger.kind, level);
              return (
                <DropdownMenuItem
                  key={type}
                  disabled={full || reason !== null}
                  onSelect={() => {
                    // A comparison begins with a variable of the trigger: those of the steps come with the step's place.
                    const step = newStep(
                      type,
                      crypto.randomUUID(),
                      context.root,
                      variablesAt(context.trigger, [], ""),
                      messages.workflows.editor.branch.defaultName,
                    );
                    setAdded(step.id);
                    onChange((list) => [...list, step]);
                  }}
                  data-testid="workflow-step-type"
                  data-type={type}
                  data-disabled-reason={reason ?? undefined}
                >
                  <span className="flex min-w-0 flex-col">
                    <span>{texts.type[type]}</span>
                    {reason !== null && <span className="text-caption text-muted">{texts.notAllowed[reason]}</span>}
                  </span>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
        {full && (
          <p className="text-caption text-muted" data-testid="workflow-steps-full">
            {texts.limitReached({ max: LIMITS.stepsPerWorkflow })}
          </p>
        )}
        {!full && requestsFull && (
          <p className="text-caption text-muted" data-testid="workflow-requests-full">
            {texts.requestsFull({ max: LIMITS.webRequestStepsPerWorkflow })}
          </p>
        )}
      </div>
    </FocusKeeper>
  );
}
