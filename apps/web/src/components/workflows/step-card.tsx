import { ArrowDown, ArrowUp, ChevronDown, CornerDownRight, Ellipsis, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { alert } from "@/lib/alertdialog";
import { formatList } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  allSteps,
  canHoldBranch,
  hasProblemUnder,
  innerLists,
  type MoveTarget,
  misplacedVariables,
  moveStep,
  moveTargets,
  stepSummary,
  variableLabel,
} from "@/lib/workflows";
import { type Messages, useLocale, useMessages } from "@/messages";
import type { WorkflowStep } from "@/types";
import { AddReactionFields } from "./add-reaction-fields";
import { AddToChannelFields } from "./add-to-channel-fields";
import { BranchFields } from "./branch-fields";
import { ConditionFields } from "./condition-fields";
import { DelayFields } from "./delay-fields";
import { FormStepFields } from "./form-step-fields";
import { SendButtonsFields } from "./send-buttons-fields";
import { SendMessageFields } from "./send-message-fields";
import type { StepContext } from "./step-context";
import { useSummaryTexts } from "./use-summary-texts";
import { useVariableNames } from "./use-variable-names";
import { WebRequestFields } from "./web-request-fields";

interface StepCardProps {
  step: WorkflowStep;
  index: number;
  count: number;
  path: string;
  // How deep the step's list stands: 0 for the list of the workflow.
  level: number;
  context: StepContext;
  initiallyOpen: boolean;
  onChange: (step: WorkflowStep) => void;
  // Changes the step as it stands when the change happens: the lists of a step branch change after a confirmation.
  onEdit: (edit: (step: WorkflowStep) => WorkflowStep) => void;
  // One place up (-1) or down (1).
  onMove: (offset: -1 | 1) => void;
  onRemove: () => void;
}

// What "Move to …" calls a list it offers.
function targetLabel(texts: Messages["workflows"]["editor"], target: MoveTarget): string {
  const { branch, otherwise, around } = texts.steps.moveTargets;
  switch (target.kind) {
    case "branch": {
      const name = target.name === "" ? texts.branch.defaultName({ position: target.branch + 1 }) : target.name;
      return target.step === null ? branch.plain({ name }) : branch.ofStep({ name, step: target.step });
    }
    case "otherwise":
      return target.step === null ? otherwise.plain : otherwise.ofStep({ step: target.step });
    case "around":
      return around({ step: target.step });
  }
}

// One step: its summary in one line, which opens the step in place to edit, and its menu with "Move up", "Move down",
// "Move to …" with the lists next to its own, and "Remove". A step with a problem says so in its summary line, also
// while it is closed; one that uses a variable not available where it stands now says which, at once.
export function StepCard({
  step,
  index,
  count,
  path,
  level,
  context,
  initiallyOpen,
  onChange,
  onEdit,
  onMove,
  onRemove,
}: StepCardProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.workflows.editor.steps;
  const [open, setOpen] = useState(initiallyOpen);
  const bodyId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const movedByMenu = useRef(false);
  const shownAt = useRef(index);
  const position = index + 1;
  const summary = stepSummary(step, useSummaryTexts(context.trigger), context.names, context.trigger, context.root);
  const editor = messages.workflows.editor;
  const labels = useVariableNames(context.trigger);
  const misplaced = [
    ...new Set(
      misplacedVariables(context.trigger, context.root, step).map(({ name }) =>
        variableLabel(name, labels, editor.stepVariableNames),
      ),
    ),
  ];
  const tooDeep = step.type === "branch" && !canHoldBranch(level);
  // A step inside that uses what is not available where it stands shows on this card too, also while it is closed.
  const holdsMisplaced = innerLists(step).some((list) =>
    allSteps(list).some((one) => misplacedVariables(context.trigger, context.root, one).length > 0),
  );
  const problem = hasProblemUnder(context.problems, path) || misplaced.length > 0 || tooDeep || holdsMisplaced;
  const targets = moveTargets(context.root, step.id);
  const { moved, setMoved } = context;
  // A step moved into one of the lists of this step branch shows there: the card opens.
  const holdsMoved =
    moved !== null &&
    moved !== step.id &&
    innerLists(step).some((list) => allSteps(list).some((one) => one.id === moved));

  useEffect(() => {
    if (holdsMoved) {
      setOpen(true);
    }
  }, [holdsMoved]);

  useEffect(() => {
    // Moved into another list, the step is rendered anew there: its menu's button takes focus again.
    if (moved === step.id) {
      setMoved(null);
      menuButton.current?.focus();
    }
  }, [moved, setMoved, step.id]);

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
  const moveTo = (target: MoveTarget) => {
    setMoved(step.id);
    context.change((root) => moveStep(root, step.id, target.to, target.index));
  };
  const remove = async () => {
    const confirm = texts.removeConfirm;
    // A step branch takes the steps of its lists with it.
    const inner = innerLists(step).reduce((total, list) => total + allSteps(list).length, 0);
    const confirmed = await alert({
      title: confirm.title({ position }),
      description: step.type === "branch" ? confirm.branchText({ count: inner }) : confirm.text,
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
      data-level={level}
      data-path={path}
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
            <span className="sr-only">{texts.number({ position })}: </span>
            <span aria-hidden="true">{position}</span>
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-label" data-testid="workflow-step-summary">
              {summary}
            </span>
            {misplaced.length > 0 ? (
              <span className="text-caption text-danger" data-testid="workflow-step-misplaced">
                {texts.misplaced({ variables: formatList(locale, misplaced) })}
              </span>
            ) : tooDeep ? (
              <span className="text-caption text-danger" data-testid="workflow-step-too-deep">
                {texts.tooDeep}
              </span>
            ) : (
              problem && (
                <span className="text-caption text-danger" data-testid="workflow-step-problem">
                  {texts.problem}
                </span>
              )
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
            aria-label={texts.actions({ position })}
            className={buttonVariants({ variant: "ghost", size: "icon" })}
            data-testid="workflow-step-menu"
          >
            <Ellipsis aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-w-xs" data-testid="workflow-step-menu-content">
            <DropdownMenuItem disabled={index === 0} onSelect={() => move(-1)} data-testid="workflow-step-up">
              <ArrowUp aria-hidden="true" />
              {texts.moveUp}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={index === count - 1} onSelect={() => move(1)} data-testid="workflow-step-down">
              <ArrowDown aria-hidden="true" />
              {texts.moveDown}
            </DropdownMenuItem>
            {targets.length > 0 && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger data-testid="workflow-step-move-to">
                  <CornerDownRight aria-hidden="true" />
                  {texts.moveTo}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent data-testid="workflow-step-move-targets">
                  {targets.map((target) => (
                    <DropdownMenuItem
                      key={`${target.to.holder}-${target.to.list}`}
                      onSelect={() => moveTo(target)}
                      data-testid="workflow-step-move-target"
                      data-kind={target.kind}
                    >
                      {targetLabel(editor, target)}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="danger" onSelect={() => void remove()} data-testid="workflow-step-remove">
              <Trash2 aria-hidden="true" />
              {texts.remove}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div id={bodyId} hidden={!open} className="border-t border-border p-3 sm:p-4">
        {open && (
          <StepFields step={step} path={path} level={level} context={context} onChange={onChange} onEdit={onEdit} />
        )}
      </div>
    </li>
  );
}

interface StepFieldsProps {
  step: WorkflowStep;
  path: string;
  level: number;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
  onEdit: (edit: (step: WorkflowStep) => WorkflowStep) => void;
}

// The fields of a step by its type; each later type brings its own.
function StepFields({ step, path, level, context, onChange, onEdit }: StepFieldsProps) {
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
    case "branch":
      return (
        <BranchFields step={step} path={path} level={level} context={context} onChange={onChange} onEdit={onEdit} />
      );
  }
}
