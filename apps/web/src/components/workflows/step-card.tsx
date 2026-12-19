import { ArrowDown, ArrowUp, ChevronDown, Ellipsis, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { alert } from "@/lib/alertdialog";
import { cn } from "@/lib/utils";
import { hasProblemUnder, stepSummary } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowStep } from "@/types";
import { AddReactionFields } from "./add-reaction-fields";
import { AddToChannelFields } from "./add-to-channel-fields";
import { ConditionFields } from "./condition-fields";
import { DelayFields } from "./delay-fields";
import { FormStepFields } from "./form-step-fields";
import { SendButtonsFields } from "./send-buttons-fields";
import { SendMessageFields } from "./send-message-fields";
import type { StepContext } from "./step-context";
import { useSummaryTexts } from "./use-summary-texts";
import { WebRequestFields } from "./web-request-fields";

interface StepCardProps {
  step: WorkflowStep;
  index: number;
  count: number;
  path: string;
  context: StepContext;
  initiallyOpen: boolean;
  onChange: (step: WorkflowStep) => void;
  // One place up (-1) or down (1).
  onMove: (offset: -1 | 1) => void;
  onRemove: () => void;
}

// One step: its summary in one line, which opens the step in place to edit, and its menu with "Move up", "Move down"
// and "Remove". A step with a problem says so in its summary line, also while it is closed.
export function StepCard({
  step,
  index,
  count,
  path,
  context,
  initiallyOpen,
  onChange,
  onMove,
  onRemove,
}: StepCardProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.steps;
  const [open, setOpen] = useState(initiallyOpen);
  const bodyId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const movedByMenu = useRef(false);
  const shownAt = useRef(index);
  const position = index + 1;
  const summary = stepSummary(step, useSummaryTexts(context.trigger), context.names, context.trigger, context.root);
  const problem = hasProblemUnder(context.problems, path);

  useEffect(() => {
    // Moving takes the card out of the document and puts it back, which takes focus from its menu's button: once the step
    // stands at its new place, focus goes back there.
    if (shownAt.current !== index && movedByMenu.current) {
      movedByMenu.current = false;
      menuButton.current?.focus();
    }
    shownAt.current = index;
  }, [index]);

  const move = (offset: -1 | 1) => {
    movedByMenu.current = true;
    onMove(offset);
  };
  const remove = async () => {
    const confirm = texts.removeConfirm;
    const confirmed = await alert({
      title: confirm.title(position),
      description: confirm.text,
      confirm: confirm.confirm,
      tone: "danger",
    });
    if (confirmed) {
      onRemove();
    }
  };

  return (
    <li
      className={cn("rounded-surface border bg-surface", problem ? "border-danger" : "border-border")}
      data-testid="workflow-step"
      data-step-id={step.id}
      data-index={index}
      data-type={step.type}
      data-open={open}
      data-problem={problem}
    >
      <div className="flex items-center gap-2 px-3">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((current) => !current)}
          className="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-2 text-left"
          data-testid="workflow-step-toggle"
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border text-caption text-muted tabular-nums">
            <span className="sr-only">{texts.number(position)}: </span>
            <span aria-hidden="true">{position}</span>
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-label" data-testid="workflow-step-summary">
              {summary}
            </span>
            {problem && (
              <span className="text-caption text-danger" data-testid="workflow-step-problem">
                {texts.problem}
              </span>
            )}
          </span>
          <ChevronDown
            aria-hidden="true"
            className={cn("size-4 shrink-0 text-muted transition-transform duration-(--dur-1)", open && "rotate-180")}
          />
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            ref={menuButton}
            aria-label={texts.actions(position)}
            className={buttonVariants({ variant: "ghost", size: "icon" })}
            data-testid="workflow-step-menu"
          >
            <Ellipsis aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" data-testid="workflow-step-menu-content">
            <DropdownMenuItem disabled={index === 0} onSelect={() => move(-1)} data-testid="workflow-step-up">
              <ArrowUp aria-hidden="true" />
              {texts.moveUp}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={index === count - 1} onSelect={() => move(1)} data-testid="workflow-step-down">
              <ArrowDown aria-hidden="true" />
              {texts.moveDown}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="danger" onSelect={() => void remove()} data-testid="workflow-step-remove">
              <Trash2 aria-hidden="true" />
              {texts.remove}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div id={bodyId} hidden={!open} className="border-t border-border p-4">
        {open && <StepFields step={step} path={path} context={context} onChange={onChange} />}
      </div>
    </li>
  );
}

interface StepFieldsProps {
  step: WorkflowStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
}

// The fields of a step by its type; each later type brings its own.
function StepFields({ step, path, context, onChange }: StepFieldsProps) {
  switch (step.type) {
    case "send_message":
      return <SendMessageFields step={step} path={path} context={context} onChange={onChange} />;
    case "send_buttons":
      return <SendButtonsFields step={step} path={path} context={context} onChange={onChange} />;
    case "form":
      return <FormStepFields step={step} path={path} context={context} onChange={onChange} />;
    case "delay":
      return <DelayFields step={step} path={path} context={context} onChange={onChange} />;
    case "condition":
      return <ConditionFields step={step} path={path} context={context} onChange={onChange} />;
    case "add_reaction":
      return <AddReactionFields step={step} path={path} context={context} onChange={onChange} />;
    case "add_to_channel":
      return <AddToChannelFields step={step} path={path} context={context} onChange={onChange} />;
    case "web_request":
      return <WebRequestFields step={step} path={path} context={context} onChange={onChange} />;
  }
}
