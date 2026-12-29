import { ArrowDown, ArrowUp, Ellipsis, Plus, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { FormField } from "@/components/form/form-field";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { BRANCH_NAME_INPUT_MAX_LENGTH, LIMITS } from "@/constants/limits";
import { alert } from "@/lib/alertdialog";
import { formatList } from "@/lib/format";
import { trimSpace } from "@/lib/text";
import {
  allSteps,
  type BranchStep,
  comparisonsSummary,
  moveItem,
  newBranch,
  problemAt,
  proposedBranchName,
  variablesAt,
} from "@/lib/workflows";
import { useLocale, useMessages } from "@/messages";
import type { WorkflowBranch, WorkflowStep } from "@/types";
import { ComparisonList } from "./comparison-list";
import type { StepContext } from "./step-context";
import { StepList } from "./step-list";
import { useVariableNames } from "./use-variable-names";

interface BranchFieldsProps {
  step: BranchStep;
  path: string;
  // How deep the list of the step stands; its own lists stand one deeper.
  level: number;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
  onEdit: (edit: (step: WorkflowStep) => WorkflowStep) => void;
}

// A step branch with what it holds (specification 3.25): a section per branch, headed by its name and what it compares,
// with its name, its comparisons and its steps, each list with its own "Add step"; then "Otherwise" with its steps. A
// branch's menu moves it up or down and removes it after a confirmation that says how many steps go with it; "Add
// branch" adds one up to `branchesPerStep`. The lists inside stand indented by one step of the spacing scale. A branch
// has no ID of its own: the list keeps one per branch, so that a branch keeps its fields when one above it goes.
export function BranchFields({ step, path, level, context, onChange, onEdit }: BranchFieldsProps) {
  const messages = useMessages();
  const locale = useLocale();
  const editor = messages.workflows.editor;
  const texts = editor.branch;
  const legend = useId();
  const branches = step.branches;
  const available = variablesAt(context.trigger, context.root, step.id);
  const [keys, setKeys] = useState<readonly string[]>(() => branches.map(() => crypto.randomUUID()));
  // A list that changed elsewhere (the saved record) keeps the branches it can and numbers the rest.
  const rows = branches.map(
    (_, index) => (keys.length === branches.length ? keys[index] : undefined) ?? `branch-${index}`,
  );
  const full = branches.length >= LIMITS.branchesPerStep;
  const listError = problemAt(context.problems, `${path}.branches`);
  const menus = useRef<(HTMLButtonElement | null)[]>([]);
  const addButton = useRef<HTMLButtonElement>(null);
  // Where focus goes once the list has its new order: the menu of a branch by its place, or the button that adds one.
  const [focusAt, setFocusAt] = useState<number | "add" | null>(null);
  // The section headings sit below the step's card, whose list sits below the heading of the steps (h2).
  const Heading = level === 0 ? "h3" : "h4";

  useEffect(() => {
    if (focusAt === null) {
      return;
    }
    if (focusAt === "add") {
      addButton.current?.focus();
    } else {
      menus.current[focusAt]?.focus();
    }
    setFocusAt(null);
  }, [focusAt]);

  // Changes the branches of the step as it stands when the change happens.
  const editBranches = (edit: (branches: readonly WorkflowBranch[]) => WorkflowBranch[]) =>
    onEdit((current) => (current.type === "branch" ? { ...current, branches: edit(current.branches) } : current));
  const setBranch = (index: number, branch: WorkflowBranch) =>
    onChange({ ...step, branches: branches.map((entry, at) => (at === index ? branch : entry)) });
  const move = (index: number, offset: -1 | 1) => {
    setKeys(moveItem(rows, index, index + offset));
    onChange({ ...step, branches: moveItem(branches, index, index + offset) });
    setFocusAt(index + offset);
  };
  // A branch without a name goes by its position.
  const headingOf = (index: number, branch: WorkflowBranch) =>
    trimSpace(branch.name) || texts.heading({ position: index + 1 });
  const remove = async (index: number) => {
    const branch = branches[index];
    if (branch === undefined) {
      return;
    }
    const confirmed = await alert({
      title: texts.removeConfirm.title({ name: headingOf(index, branch) }),
      description: texts.removeConfirm.text({ count: allSteps(branch.steps).length }),
      confirm: texts.removeConfirm.confirm,
      tone: "danger",
    });
    if (!confirmed) {
      return;
    }
    setKeys(rows.filter((_, at) => at !== index));
    editBranches((current) => current.filter((_, at) => at !== index));
    setFocusAt(index < branches.length - 1 ? index : index > 0 ? index - 1 : "add");
  };
  const variableNames = useVariableNames(context.trigger);
  const summaryLabels = {
    variables: variableNames,
    stepVariables: editor.stepVariableNames,
  };
  const words = {
    ...texts.summary,
    operators: editor.condition.operators,
    list: (items: readonly string[]) => formatList(locale, items),
  };

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="branch-fields">
      <div className="flex flex-col gap-1">
        <p id={legend} className="text-label">
          {texts.label}
        </p>
        <p className="text-caption text-muted">{texts.hint({ max: LIMITS.branchesPerStep })}</p>
      </div>
      <ol aria-labelledby={legend} className="flex flex-col gap-6" data-testid="branch-list">
        {branches.map((branch, index) => {
          const at = `${path}.branches[${index}]`;
          const heading = headingOf(index, branch);
          const nameError = problemAt(context.problems, `${at}.name`);
          return (
            <BranchSection
              key={rows[index]}
              testId="branch"
              index={index}
              heading={heading}
              Heading={Heading}
              summary={comparisonsSummary(branch.conditions, available, words, summaryLabels, context.names)}
              menu={
                <DropdownMenu>
                  <DropdownMenuTrigger
                    ref={(element) => {
                      menus.current[index] = element;
                    }}
                    aria-label={texts.actions({ position: index + 1 })}
                    className={buttonVariants({ variant: "ghost", size: "icon" })}
                    data-testid="branch-menu"
                  >
                    <Ellipsis aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" data-testid="branch-menu-content">
                    <DropdownMenuItem disabled={index === 0} onSelect={() => move(index, -1)} data-testid="branch-up">
                      <ArrowUp aria-hidden="true" />
                      {texts.moveUp}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={index === branches.length - 1}
                      onSelect={() => move(index, 1)}
                      data-testid="branch-down"
                    >
                      <ArrowDown aria-hidden="true" />
                      {texts.moveDown}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="danger" onSelect={() => void remove(index)} data-testid="branch-remove">
                      <Trash2 aria-hidden="true" />
                      {texts.remove}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              }
            >
              <FormField
                label={texts.name({ position: index + 1 })}
                error={
                  nameError === null
                    ? null
                    : nameError === "too_long"
                      ? texts.tooLong({ max: LIMITS.branchNameLength })
                      : nameError === "required"
                        ? texts.nameRequired
                        : messages.fieldErrors[nameError]
                }
                errorCode={nameError}
                testId="branch-name"
              >
                {(control) => (
                  <div className="max-w-xs">
                    <Input
                      {...control}
                      value={branch.name}
                      onChange={(event) => setBranch(index, { ...branch, name: event.target.value })}
                      maxLength={BRANCH_NAME_INPUT_MAX_LENGTH}
                      autoComplete="off"
                      data-testid="branch-name"
                    />
                  </div>
                )}
              </FormField>
              <ComparisonList
                comparisons={branch.conditions}
                path={at}
                available={available}
                context={context}
                legend={texts.conditions}
                hint={texts.conditionsHint({ max: LIMITS.conditionsPerStep })}
                listLabel={texts.conditionList({ name: heading })}
                fullText={texts.conditionsFull({ max: LIMITS.conditionsPerStep })}
                testId="branch-conditions"
                onChange={(conditions) => setBranch(index, { ...branch, conditions })}
              />
              <StepList
                steps={branch.steps}
                path={`${at}.steps`}
                level={level + 1}
                label={editor.steps.inBranch({ name: heading })}
                context={context}
                onChange={(edit) =>
                  editBranches((current) =>
                    current.map((entry, position) =>
                      position === index ? { ...entry, steps: edit(entry.steps) } : entry,
                    ),
                  )
                }
              />
            </BranchSection>
          );
        })}
      </ol>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          ref={addButton}
          variant="secondary"
          size="sm"
          disabled={full}
          onClick={() => {
            setKeys([...rows, crypto.randomUUID()]);
            onChange({
              ...step,
              branches: [...branches, newBranch(proposedBranchName(branches, texts.defaultName), available)],
            });
            setFocusAt(branches.length);
          }}
          data-testid="branch-add"
        >
          <Plus aria-hidden="true" />
          {texts.add}
        </Button>
        {full && (
          <p className="text-caption text-muted" data-testid="branch-full">
            {texts.full({ max: LIMITS.branchesPerStep })}
          </p>
        )}
      </div>
      {listError !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="branch-error" data-code={listError}>
          {listError === "too_long"
            ? texts.full({ max: LIMITS.branchesPerStep })
            : listError === "too_short"
              ? texts.tooFew({ min: LIMITS.branchesMinPerStep })
              : messages.fieldErrors[listError]}
        </p>
      )}
      <div className="flex flex-col gap-3" data-testid="branch-otherwise">
        <div className="flex flex-col gap-1">
          <Heading className="text-label">{texts.otherwise}</Heading>
          <p className="text-caption text-muted">{texts.otherwiseHint}</p>
        </div>
        <div className="border-l-2 border-border pl-3">
          <StepList
            steps={step.otherwise}
            path={`${path}.otherwise`}
            level={level + 1}
            label={editor.steps.inOtherwise}
            context={context}
            onChange={(edit) =>
              onEdit((current) =>
                current.type === "branch" ? { ...current, otherwise: edit(current.otherwise) } : current,
              )
            }
          />
        </div>
      </div>
    </div>
  );
}

interface BranchSectionProps {
  testId: string;
  index: number;
  heading: string;
  Heading: "h3" | "h4";
  // What the branch compares, in one line under its name.
  summary: string;
  menu: ReactNode;
  children: ReactNode;
}

// One branch: its heading with what it compares and its menu, then its fields and steps, indented.
function BranchSection({ testId, index, heading, Heading, summary, menu, children }: BranchSectionProps) {
  const headingId = useId();
  return (
    <li data-testid={testId} data-index={index}>
      <section aria-labelledby={headingId} className="flex flex-col gap-3">
        <div className="flex items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Heading id={headingId} className="truncate text-label" data-testid="branch-heading">
              {heading}
            </Heading>
            <p className="text-caption text-muted" data-testid="branch-summary">
              {summary}
            </p>
          </div>
          {menu}
        </div>
        <div className="flex flex-col gap-4 border-l-2 border-border pl-3">{children}</div>
      </section>
    </li>
  );
}
