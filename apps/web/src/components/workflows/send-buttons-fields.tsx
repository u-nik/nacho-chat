import { useQueries } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Ellipsis, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { FormField } from "@/components/form/form-field";
import { ErrorNote } from "@/components/layout/error-note";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { MemberPicker } from "@/components/members/member-picker";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { BUTTON_LABEL_INPUT_MAX_LENGTH, LIMITS, STEP_KEY_MAX_LENGTH } from "@/constants/limits";
import { BUTTON_EXPIRY_HOURS, BUTTON_STYLES, CHOOSER_KINDS } from "@/constants/workflows";
import type { FieldErrorCode } from "@/lib/api/errors";
import { memberQueries } from "@/lib/queries/members";
import {
  choosersOf,
  type FieldProblem,
  moveItem,
  placeholderFor,
  problemAt,
  problemUnder,
  sendsDirect,
  variableLabel,
  variableLabels,
  variablesAt,
} from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Member, WorkflowButton, WorkflowChoosers, WorkflowStep, WorkflowTrigger } from "@/types";
import { SendMessageFields } from "./send-message-fields";
import type { StepContext } from "./step-context";

type SendButtonsStep = Extract<WorkflowStep, { type: "send_buttons" }>;

interface SendButtonsFieldsProps {
  step: SendButtonsStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
}

// The first problem of the fields under a path, such as `steps[2].choosers.variables[1]` under its list.

// "Send a message with buttons": the key that names its variables, the fields of "Send a message", the buttons, who may
// choose and how long the buttons stay open (specification 3.25).
export function SendButtonsFields({ step, path, context, onChange }: SendButtonsFieldsProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.sendButtons;
  const { problems } = context;
  const key = step.key ?? "";
  const keyError = problemAt(problems, `${path}.key`);
  const hoursError = problemAt(problems, `${path}.expiresInHours`);
  const hours = step.expiresInHours ?? LIMITS.buttonsDefaultHours;
  const offered = BUTTON_EXPIRY_HOURS.includes(hours) ? BUTTON_EXPIRY_HOURS : [...BUTTON_EXPIRY_HOURS, hours];
  const message = (code: FieldErrorCode | null, invalid: string) =>
    code === null ? null : code === "invalid" ? invalid : messages.fieldErrors[code];
  const shownKey = key === "" ? "key" : key;

  return (
    <div className="flex flex-col gap-6" data-testid="send-buttons-fields">
      <FormField
        label={texts.key}
        hint={texts.keyHint(placeholderFor(`steps.${shownKey}.button`), placeholderFor(`steps.${shownKey}.member`))}
        error={keyError === "too_long" ? texts.tooLong(STEP_KEY_MAX_LENGTH) : message(keyError, texts.keyInvalid)}
        errorCode={keyError}
        testId="step-key"
      >
        {(control) => (
          <div className="max-w-xs">
            <Input
              {...control}
              value={key}
              onChange={(event) => onChange({ ...step, key: event.target.value })}
              maxLength={STEP_KEY_MAX_LENGTH * 2}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              data-testid="step-key"
            />
          </div>
        )}
      </FormField>
      <SendMessageFields step={step} path={path} context={context} onChange={onChange} />
      <ButtonList step={step} path={path} problems={problems} onChange={onChange} />
      <Choosers step={step} path={path} context={context} onChange={onChange} />
      <FormField
        label={texts.expiry}
        hint={texts.expiryHint}
        error={message(hoursError, texts.expiryInvalid)}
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
                  {texts.hours(option)}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
      </FormField>
    </div>
  );
}

interface ButtonListProps {
  step: SendButtonsStep;
  path: string;
  problems: readonly FieldProblem[];
  onChange: (step: WorkflowStep) => void;
}

// The buttons in their order, each with its label, its look and a menu to move and remove it; "Add button" up to the
// most a message carries. A button has no ID of its own: the list keeps one per row, so that a row moves with its button.
function ButtonList({ step, path, problems, onChange }: ButtonListProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.sendButtons;
  const buttons = step.buttons ?? [];
  const legend = useId();
  const [keys, setKeys] = useState<readonly string[]>(() => buttons.map(() => crypto.randomUUID()));
  // A list that changed elsewhere (the saved record) keeps the rows it can and numbers the rest.
  const rows = buttons.map((_, index) => (keys.length === buttons.length ? keys[index] : undefined) ?? `row-${index}`);
  const full = buttons.length >= LIMITS.buttonsPerMessage;
  const listError = problemAt(problems, `${path}.buttons`);
  const set = (next: WorkflowButton[], nextKeys: readonly string[]) => {
    setKeys(nextKeys);
    onChange({ ...step, buttons: next });
  };

  return (
    <fieldset aria-labelledby={legend} className="flex min-w-0 flex-col gap-3" data-testid="step-buttons">
      <div className="flex flex-col gap-1">
        <p id={legend} className="text-label">
          {texts.buttons}
        </p>
        <p className="text-caption text-muted">{texts.buttonsHint(LIMITS.buttonsPerMessage)}</p>
      </div>
      <FocusKeeper className="gap-3">
        {buttons.length > 0 && (
          <ol aria-label={texts.buttonsList} className="flex flex-col gap-2" data-testid="step-button-list">
            {buttons.map((button, index) => (
              <ButtonRow
                key={rows[index]}
                button={button}
                index={index}
                count={buttons.length}
                path={`${path}.buttons[${index}]`}
                problems={problems}
                onChange={(next) =>
                  set(
                    buttons.map((entry, at) => (at === index ? next : entry)),
                    rows,
                  )
                }
                onMove={(offset) =>
                  set(moveItem(buttons, index, index + offset), moveItem(rows, index, index + offset))
                }
                onRemove={() =>
                  set(
                    buttons.filter((_, at) => at !== index),
                    rows.filter((_, at) => at !== index),
                  )
                }
              />
            ))}
          </ol>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            size="sm"
            disabled={full}
            onClick={() => set([...buttons, { label: "", style: "plain" }], [...rows, crypto.randomUUID()])}
            data-testid="step-button-add"
          >
            <Plus aria-hidden="true" />
            {texts.add}
          </Button>
          {full && (
            <p className="text-caption text-muted" data-testid="step-buttons-full">
              {texts.full(LIMITS.buttonsPerMessage)}
            </p>
          )}
        </div>
      </FocusKeeper>
      {listError !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="step-buttons-error" data-code={listError}>
          {listError === "too_long"
            ? texts.full(LIMITS.buttonsPerMessage)
            : listError === "required"
              ? texts.buttonsRequired
              : messages.fieldErrors[listError]}
        </p>
      )}
    </fieldset>
  );
}

interface ButtonRowProps {
  button: WorkflowButton;
  index: number;
  count: number;
  path: string;
  problems: readonly FieldProblem[];
  onChange: (button: WorkflowButton) => void;
  onMove: (offset: -1 | 1) => void;
  onRemove: () => void;
}

function ButtonRow({ button, index, count, path, problems, onChange, onMove, onRemove }: ButtonRowProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.sendButtons;
  const position = index + 1;
  const labelId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const movedByMenu = useRef(false);
  const shownAt = useRef(index);
  const labelError = problemAt(problems, `${path}.label`);
  const styleError = problemAt(problems, `${path}.style`);
  const error = labelError ?? styleError;

  useEffect(() => {
    // Moving takes the row out of the document and puts it back: focus goes back to its menu's button there.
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

  return (
    <li className="flex flex-col gap-1" data-testid="step-button" data-index={index}>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={button.label}
          onChange={(event) => onChange({ ...button, label: event.target.value })}
          maxLength={BUTTON_LABEL_INPUT_MAX_LENGTH}
          aria-label={texts.buttonLabel(position)}
          aria-invalid={labelError === null ? undefined : true}
          aria-describedby={error === null ? undefined : `${labelId}-error`}
          className="min-w-40 flex-1"
          data-testid="step-button-label"
        />
        <NativeSelect
          value={button.style ?? "plain"}
          onChange={(event) => {
            const style = BUTTON_STYLES.find((candidate) => candidate === event.target.value);
            if (style !== undefined) {
              onChange({ ...button, style });
            }
          }}
          aria-label={texts.buttonStyle(position)}
          aria-invalid={styleError === null ? undefined : true}
          className="w-40"
          data-testid="step-button-style"
        >
          {BUTTON_STYLES.map((style) => (
            <option key={style} value={style}>
              {texts.styles[style]}
            </option>
          ))}
        </NativeSelect>
        <DropdownMenu>
          <DropdownMenuTrigger
            ref={menuButton}
            aria-label={texts.buttonActions(position)}
            className={buttonVariants({ variant: "ghost", size: "icon" })}
            data-testid="step-button-menu"
          >
            <Ellipsis aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" data-testid="step-button-menu-content">
            <DropdownMenuItem disabled={index === 0} onSelect={() => move(-1)} data-testid="step-button-up">
              <ArrowUp aria-hidden="true" />
              {texts.moveUp}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={index === count - 1} onSelect={() => move(1)} data-testid="step-button-down">
              <ArrowDown aria-hidden="true" />
              {texts.moveDown}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="danger" onSelect={onRemove} data-testid="step-button-remove">
              <Trash2 aria-hidden="true" />
              {texts.remove}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {error !== null && (
        <p
          id={`${labelId}-error`}
          role="alert"
          className="text-caption text-danger"
          data-testid="step-button-error"
          data-code={error}
        >
          {error === "too_long"
            ? texts.tooLong(LIMITS.buttonLabelLength)
            : error === "invalid"
              ? texts.labelInvalid
              : messages.fieldErrors[error]}
        </p>
      )}
    </li>
  );
}

interface ChoosersProps {
  step: SendButtonsStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
}

// Who may choose: everybody in the conversation, whoever started the run, or members the step names and those member
// variables hold that are available at the step, together up to the most a message names. A direct message goes to
// one person, who chooses: there it asks nothing. Nobody starts the run of a schedule: "whoever started the run" is
// offered only where the trigger has somebody, or where the step names it already, so that it can be changed.
function Choosers({ step, path, context, onChange }: ChoosersProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.sendButtons;
  const { space, problems } = context;
  const legend = useId();
  const choosers: WorkflowChoosers = step.choosers ?? { kind: "everyone" };
  const memberIds = choosers.memberIds ?? [];
  const chosenVariables = choosers.variables ?? [];
  const count = memberIds.length + chosenVariables.length;
  const full = count >= LIMITS.choosersPerMessage;
  const memberVariables = variablesAt(context.trigger, context.root, step.id).filter(
    (variable) => variable.type === "member",
  );
  const kinds = CHOOSER_KINDS.filter(
    (kind) =>
      kind !== "starter" ||
      choosers.kind === "starter" ||
      memberVariables.some((variable) => variable.name === "trigger.member"),
  );
  // Variables a step named that are not available here (any more) stay listed, so that they can be taken out.
  const offeredVariables = [
    ...memberVariables.map((variable) => variable.name),
    ...chosenVariables.filter((name) => !memberVariables.some((variable) => variable.name === name)),
  ];
  const results = useQueries({ queries: memberIds.map((id) => memberQueries.one(space.id, id)) });
  const selected = results.flatMap((result): Member[] => (result.data === undefined ? [] : [result.data]));
  const kindError = problemAt(problems, `${path}.choosers.kind`);
  const membersError = problemUnder(problems, `${path}.choosers.memberIds`);
  const variablesError = problemUnder(problems, `${path}.choosers.variables`);
  const listError = membersError ?? variablesError ?? problemAt(problems, `${path}.choosers`);
  const set = (next: WorkflowChoosers) => onChange({ ...step, choosers: next });
  const triggerMembers: Readonly<Partial<Record<WorkflowTrigger["kind"], string>>> =
    messages.workflows.editor.triggerMemberNames;
  // `trigger.member`, whoever started the run, is named by who it is for the trigger: whoever reacted, joined, ….
  const names = variableLabels(context.trigger.kind, messages.workflows.editor.variableNames, triggerMembers);
  const starter = triggerMembers[context.trigger.kind] ?? texts.chooserKinds.starter;
  const stepNames = messages.workflows.editor.stepVariableNames;

  if (sendsDirect(step.to)) {
    return (
      <div className="flex flex-col gap-1" data-testid="step-choosers" data-direct="true">
        <p className="text-label">{texts.choosers}</p>
        <p className="text-caption text-muted" data-testid="step-choosers-direct">
          {texts.chooserDirect}
        </p>
        {kindError !== null && (
          <p role="alert" className="text-caption text-danger" data-testid="step-choosers-error" data-code={kindError}>
            {texts.directInvalid}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-testid="step-choosers" data-direct="false">
      <FormField
        label={texts.choosers}
        error={
          kindError === null
            ? null
            : kindError === "not_allowed"
              ? texts.directInvalid
              : kindError === "invalid" && choosers.kind === "starter"
                ? texts.starterInvalid
                : messages.fieldErrors[kindError]
        }
        errorCode={kindError}
        testId="step-choosers-kind"
      >
        {(control) => (
          <div className="max-w-sm">
            <NativeSelect
              {...control}
              value={choosers.kind}
              onChange={(event) => {
                const kind = CHOOSER_KINDS.find((candidate) => candidate === event.target.value);
                if (kind !== undefined) {
                  set(choosersOf(kind, choosers));
                }
              }}
              data-testid="step-choosers-kind"
            >
              {kinds.map((kind) => (
                <option key={kind} value={kind}>
                  {kind === "starter" ? starter : texts.chooserKinds[kind]}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
      </FormField>
      {choosers.kind === "members" && (
        <fieldset aria-labelledby={legend} className="flex min-w-0 flex-col gap-3" data-testid="step-choosers-members">
          <p id={legend} className="text-label">
            {texts.chooserMembers}
          </p>
          <MemberPicker
            space={space}
            withSelf
            selected={selected}
            onToggle={(member) =>
              set({
                ...choosers,
                memberIds: memberIds.includes(member.id)
                  ? memberIds.filter((id) => id !== member.id)
                  : [...memberIds, member.id],
              })
            }
            full={full}
            none={messages.workflows.editor.sendMessage.noMembers}
            noneTestId="step-choosers-none"
          />
          {results.map((result, index) =>
            result.isError ? (
              <ErrorNote key={memberIds[index]} error={result.error} testId="step-chooser-load-error" />
            ) : null,
          )}
          <div className="flex flex-col gap-2">
            <p className="text-label">{texts.chooserVariables}</p>
            {offeredVariables.length === 0 ? (
              <p className="text-caption text-muted" data-testid="step-choosers-no-variables">
                {texts.noVariables}
              </p>
            ) : (
              <ul className="flex flex-col gap-1" data-testid="step-choosers-variables">
                {offeredVariables.map((name) => {
                  const checked = chosenVariables.includes(name);
                  const id = `${legend}-${name}`;
                  return (
                    <li key={name} className="flex items-center gap-3">
                      <Checkbox
                        id={id}
                        checked={checked}
                        disabled={full && !checked}
                        onCheckedChange={() =>
                          set({
                            ...choosers,
                            variables: checked
                              ? chosenVariables.filter((entry) => entry !== name)
                              : [...chosenVariables, name],
                          })
                        }
                        data-testid="step-chooser-variable"
                        data-name={name}
                      />
                      <label htmlFor={id} className="flex min-h-10 items-center text-label pointer-coarse:min-h-touch">
                        {variableLabel(name, names, stepNames)}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <p className="text-caption text-muted" data-testid="step-choosers-count">
            {texts.choosersCount(count, LIMITS.choosersPerMessage)}
          </p>
        </fieldset>
      )}
      {listError !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="step-choosers-error" data-code={listError}>
          {listError === "too_long"
            ? texts.choosersFull(LIMITS.choosersPerMessage)
            : listError === "required"
              ? texts.choosersRequired
              : listError === "invalid"
                ? texts.choosersInvalid
                : messages.fieldErrors[listError]}
        </p>
      )}
    </div>
  );
}
