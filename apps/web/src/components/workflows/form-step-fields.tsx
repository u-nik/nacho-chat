import { ArrowDown, ArrowUp, Ellipsis, Plus, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { FormField } from "@/components/form/form-field";
import { FocusKeeper } from "@/components/layout/focus-keeper";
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
import { Textarea } from "@/components/ui/textarea";
import { LIMITS, STEP_KEY_MAX_LENGTH } from "@/constants/limits";
import type { FieldErrorCode } from "@/lib/api/errors";
import {
  DEFAULT_FORM_BUTTON,
  FORM_FIELD_TYPES,
  FORM_FILLER,
  proposedFieldKey,
  repeatsOption,
  withFieldType,
} from "@/lib/workflow-forms";
import {
  type FieldProblem,
  isStartForm,
  messageSettingsProblem,
  moveItem,
  placeholderFor,
  problemAt,
  problemUnder,
} from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { FormField as FormFieldValue, WorkflowStep } from "@/types";
import { Choosers } from "./choosers";
import { ExpiryField } from "./expiry-field";
import { SendMessageFields } from "./send-message-fields";
import type { StepContext } from "./step-context";

type FormStep = Extract<WorkflowStep, { type: "form" }>;

interface FormStepFieldsProps {
  step: FormStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
}

// "Collect answers in a form" (3.25): first in a workflow started by hand it opens at its start, else sends a button.
export function FormStepFields({ step, path, context, onChange }: FormStepFieldsProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.formStep;
  const buttonTexts = messages.workflows.editor.sendButtons;
  const { problems } = context;
  const start = isStartForm(context.trigger, context.root, step);
  const key = step.key ?? "";
  const shownKey = key === "" ? "key" : key;
  const keyError = problemAt(problems, `${path}.key`);
  const titleError = problemAt(problems, `${path}.title`);
  const introError = problemAt(problems, `${path}.intro`);
  const labelError = problemAt(problems, `${path}.buttonLabel`);
  const kept = messageSettingsProblem(problems, path);
  const message = (code: FieldErrorCode | null, max: number, invalid?: string) =>
    code === null
      ? null
      : code === "too_long"
        ? texts.tooLong({ max })
        : code === "invalid" && invalid !== undefined
          ? invalid
          : messages.fieldErrors[code];

  return (
    <div className="flex flex-col gap-6" data-testid="form-step-fields" data-start={start}>
      <p className="text-caption text-muted" data-testid="form-step-where">
        {texts.start}
      </p>
      <FormField
        label={buttonTexts.key}
        hint={texts.keyHint({
          answer: placeholderFor(`steps.${shownKey}.<…>`),
          member: placeholderFor(`steps.${shownKey}.${FORM_FILLER}`),
        })}
        error={message(keyError, STEP_KEY_MAX_LENGTH, buttonTexts.keyInvalid)}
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
      <FormField
        label={texts.title}
        hint={texts.titleHint}
        error={message(titleError, LIMITS.formTitleLength)}
        errorCode={titleError}
        testId="form-title"
      >
        {(control) => (
          <Input
            {...control}
            value={step.title ?? ""}
            onChange={(event) => onChange({ ...step, title: event.target.value })}
            maxLength={LIMITS.formTitleLength * 2}
            autoComplete="off"
            data-testid="form-title"
          />
        )}
      </FormField>
      <FormField
        label={texts.intro}
        note={texts.optional}
        hint={texts.introHint}
        error={message(introError, LIMITS.formIntroLength)}
        errorCode={introError}
        testId="form-intro"
      >
        {(control) => (
          <Textarea
            {...control}
            value={step.intro ?? ""}
            onChange={(event) => onChange({ ...step, intro: event.target.value })}
            rows={2}
            data-testid="form-intro"
          />
        )}
      </FormField>
      <FieldList step={step} path={path} problems={problems} onChange={onChange} />
      {(!start || kept) && (
        <>
          <SendMessageFields step={step} path={path} context={context} onChange={onChange} withText={false} />
          <FormField
            label={texts.buttonLabel}
            note={texts.optional}
            hint={texts.buttonLabelHint({ fallback: DEFAULT_FORM_BUTTON })}
            error={message(labelError, LIMITS.buttonLabelLength)}
            errorCode={labelError}
            testId="form-button-label"
          >
            {(control) => (
              <div className="max-w-sm">
                <Input
                  {...control}
                  value={step.buttonLabel ?? ""}
                  placeholder={DEFAULT_FORM_BUTTON}
                  onChange={(event) => onChange({ ...step, buttonLabel: event.target.value })}
                  maxLength={LIMITS.buttonLabelLength * 2}
                  autoComplete="off"
                  data-testid="form-button-label"
                />
              </div>
            )}
          </FormField>
          <Choosers
            step={step}
            path={path}
            context={context}
            onChange={onChange}
            label={texts.fillers}
            direct={texts.fillersDirect}
            reset={texts.fillersReset}
          />
          <ExpiryField step={step} path={path} context={context} onChange={onChange} hint={texts.expiryHint} />
        </>
      )}
    </div>
  );
}

interface FieldListProps {
  step: FormStep;
  path: string;
  problems: readonly FieldProblem[];
  onChange: (step: WorkflowStep) => void;
}

// A field has no ID of its own: the list keeps one per row, so that a row moves with its field.
function FieldList({ step, path, problems, onChange }: FieldListProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.formStep;
  const fields = step.fields ?? [];
  const legend = useId();
  const [keys, setKeys] = useState<readonly string[]>(() => fields.map(() => crypto.randomUUID()));
  // A list that changed elsewhere (the saved record) keeps the rows it can and numbers the rest.
  const rows = fields.map((_, index) => (keys.length === fields.length ? keys[index] : undefined) ?? `row-${index}`);
  const full = fields.length >= LIMITS.formFields;
  const listError = problemAt(problems, `${path}.fields`);
  const set = (next: FormFieldValue[], nextKeys: readonly string[]) => {
    setKeys(nextKeys);
    onChange({ ...step, fields: next });
  };

  return (
    <fieldset aria-labelledby={legend} className="flex min-w-0 flex-col gap-3" data-testid="form-fields">
      <div className="flex flex-col gap-1">
        <p id={legend} className="text-label">
          {texts.fields}
        </p>
        <p className="text-caption text-muted">{texts.fieldsHint({ max: LIMITS.formFields })}</p>
      </div>
      <FocusKeeper className="gap-3">
        {fields.length > 0 && (
          <ol aria-label={texts.fieldsList} className="flex flex-col gap-3" data-testid="form-field-list">
            {fields.map((field, index) => (
              <FieldRow
                key={rows[index]}
                field={field}
                index={index}
                count={fields.length}
                stepKey={step.key ?? ""}
                path={`${path}.fields[${index}]`}
                problems={problems}
                onChange={(next) =>
                  set(
                    fields.map((entry, at) => (at === index ? next : entry)),
                    rows,
                  )
                }
                onMove={(offset) => set(moveItem(fields, index, index + offset), moveItem(rows, index, index + offset))}
                onRemove={() =>
                  set(
                    fields.filter((_, at) => at !== index),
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
            onClick={() =>
              set(
                [...fields, { key: proposedFieldKey(fields), label: "", hint: "", type: "text", required: false }],
                [...rows, crypto.randomUUID()],
              )
            }
            data-testid="form-field-add"
          >
            <Plus aria-hidden="true" />
            {texts.add}
          </Button>
          {full && (
            <p className="text-caption text-muted" data-testid="form-fields-full">
              {texts.full({ max: LIMITS.formFields })}
            </p>
          )}
        </div>
      </FocusKeeper>
      {listError !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="form-fields-error" data-code={listError}>
          {listError === "too_long"
            ? texts.full({ max: LIMITS.formFields })
            : listError === "required"
              ? texts.fieldsRequired
              : messages.fieldErrors[listError]}
        </p>
      )}
    </fieldset>
  );
}

interface FieldRowProps {
  field: FormFieldValue;
  index: number;
  count: number;
  stepKey: string;
  path: string;
  problems: readonly FieldProblem[];
  onChange: (field: FormFieldValue) => void;
  onMove: (offset: -1 | 1) => void;
  onRemove: () => void;
}

function FieldRow({ field, index, count, stepKey, path, problems, onChange, onMove, onRemove }: FieldRowProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.formStep;
  const position = index + 1;
  const heading = useId();
  const requiredId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const movedByMenu = useRef(false);
  const shownAt = useRef(index);
  const labelError = problemAt(problems, `${path}.label`);
  const keyError = problemAt(problems, `${path}.key`);
  const typeError = problemAt(problems, `${path}.type`);
  const hintError = problemAt(problems, `${path}.hint`);
  const message = (code: FieldErrorCode | null, max: number, invalid?: string) =>
    code === null
      ? null
      : code === "too_long"
        ? texts.tooLong({ max })
        : code === "invalid" && invalid !== undefined
          ? invalid
          : messages.fieldErrors[code];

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
    <li
      aria-labelledby={heading}
      className="flex flex-col gap-3 rounded-surface border border-border p-3"
      data-testid="form-field"
      data-index={index}
      data-problem={problemUnder(problems, path) !== null}
    >
      <div className="flex items-center gap-2">
        <p id={heading} className="min-w-0 flex-1 truncate text-label">
          {texts.field({ position })}
        </p>
        <DropdownMenu>
          <DropdownMenuTrigger
            ref={menuButton}
            aria-label={texts.fieldActions({ position })}
            className={buttonVariants({ variant: "ghost", size: "icon" })}
            data-testid="form-field-menu"
          >
            <Ellipsis aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" data-testid="form-field-menu-content">
            <DropdownMenuItem disabled={index === 0} onSelect={() => move(-1)} data-testid="form-field-up">
              <ArrowUp aria-hidden="true" />
              {texts.moveUp}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={index === count - 1} onSelect={() => move(1)} data-testid="form-field-down">
              <ArrowDown aria-hidden="true" />
              {texts.moveDown}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="danger" onSelect={onRemove} data-testid="form-field-remove">
              <Trash2 aria-hidden="true" />
              {texts.remove}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField
          label={texts.fieldLabel}
          error={message(labelError, LIMITS.formLabelLength)}
          errorCode={labelError}
          testId="form-field-label"
        >
          {(control) => (
            <Input
              {...control}
              value={field.label}
              onChange={(event) => onChange({ ...field, label: event.target.value })}
              maxLength={LIMITS.formLabelLength * 2}
              autoComplete="off"
              data-testid="form-field-label"
            />
          )}
        </FormField>
        <FormField label={texts.fieldType} error={message(typeError, 0)} errorCode={typeError} testId="form-field-type">
          {(control) => (
            <NativeSelect
              {...control}
              value={field.type}
              onChange={(event) => {
                const type = FORM_FIELD_TYPES.find((candidate) => candidate === event.target.value);
                if (type !== undefined) {
                  onChange(withFieldType(field, type));
                }
              }}
              data-testid="form-field-type"
            >
              {FORM_FIELD_TYPES.map((type) => (
                <option key={type} value={type}>
                  {texts.types[type]}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <FormField
          label={texts.fieldKey}
          hint={texts.fieldKeyHint({
            variable: placeholderFor(`steps.${stepKey === "" ? "key" : stepKey}.${field.key}`),
          })}
          error={message(keyError, STEP_KEY_MAX_LENGTH, texts.fieldKeyInvalid)}
          errorCode={keyError}
          testId="form-field-key"
        >
          {(control) => (
            <Input
              {...control}
              value={field.key}
              onChange={(event) => onChange({ ...field, key: event.target.value })}
              maxLength={STEP_KEY_MAX_LENGTH * 2}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              data-testid="form-field-key"
            />
          )}
        </FormField>
        <FormField
          label={texts.fieldHint}
          note={texts.optional}
          error={message(hintError, LIMITS.formHintLength)}
          errorCode={hintError}
          testId="form-field-hint"
        >
          {(control) => (
            <Input
              {...control}
              value={field.hint ?? ""}
              onChange={(event) => onChange({ ...field, hint: event.target.value })}
              maxLength={LIMITS.formHintLength * 2}
              autoComplete="off"
              data-testid="form-field-hint"
            />
          )}
        </FormField>
      </div>
      <div className="flex items-center gap-3">
        <Checkbox
          id={requiredId}
          checked={field.required === true}
          onCheckedChange={(checked) => onChange({ ...field, required: checked === true })}
          data-testid="form-field-required"
        />
        <label htmlFor={requiredId} className="flex min-h-10 items-center text-label pointer-coarse:min-h-touch">
          {texts.fieldRequired}
        </label>
      </div>
      {field.type === "select" && (
        <OptionList field={field} position={position} path={path} problems={problems} onChange={onChange} />
      )}
    </li>
  );
}

interface OptionListProps {
  field: FormFieldValue;
  position: number;
  path: string;
  problems: readonly FieldProblem[];
  onChange: (field: FormFieldValue) => void;
}

// The options of a choice, each on its own line with a button that removes it; "Add option" up to the most.
function OptionList({ field, position, path, problems, onChange }: OptionListProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.formStep;
  const options = field.options ?? [];
  const legend = useId();
  const listError = problemAt(problems, `${path}.options`);
  const full = options.length >= LIMITS.formOptionsMax;
  // Options carry no ID: the list keeps one per row, so that removing one does not hand its row to the next.
  const [keys, setKeys] = useState<readonly string[]>(() => options.map(() => crypto.randomUUID()));
  const rows = options.map((_, index) => (keys.length === options.length ? keys[index] : undefined) ?? `row-${index}`);
  const set = (next: string[], nextKeys: readonly string[]) => {
    setKeys(nextKeys);
    onChange({ ...field, options: next });
  };

  return (
    <fieldset aria-labelledby={legend} className="flex min-w-0 flex-col gap-2" data-testid="form-field-options">
      <div className="flex flex-col gap-1">
        <p id={legend} className="text-label">
          {texts.options}
        </p>
        <p className="text-caption text-muted">
          {texts.optionsHint({ min: LIMITS.formOptionsMin, max: LIMITS.formOptionsMax })}
        </p>
      </div>
      <FocusKeeper className="gap-2">
        <ul className="flex flex-col gap-2">
          {options.map((option, index) => {
            const error = problemAt(problems, `${path}.options[${index}]`);
            const errorId = `${legend}-${rows[index]}-error`;
            return (
              <li key={rows[index]} className="flex flex-col gap-1" data-testid="form-option">
                <div className="flex items-center gap-2">
                  <Input
                    value={option}
                    onChange={(event) =>
                      set(
                        options.map((entry, at) => (at === index ? event.target.value : entry)),
                        rows,
                      )
                    }
                    maxLength={LIMITS.formOptionLength * 2}
                    aria-label={texts.option({ field: position, position: index + 1 })}
                    aria-invalid={error === null ? undefined : true}
                    aria-describedby={error === null ? undefined : errorId}
                    autoComplete="off"
                    className="min-w-40 flex-1"
                    data-testid="form-option-input"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={texts.removeOption({ field: position, position: index + 1 })}
                    onClick={() =>
                      set(
                        options.filter((_, at) => at !== index),
                        rows.filter((_, at) => at !== index),
                      )
                    }
                    data-testid="form-option-remove"
                  >
                    <X aria-hidden="true" />
                  </Button>
                </div>
                {error !== null && (
                  <p
                    id={errorId}
                    role="alert"
                    className="text-caption text-danger"
                    data-testid="form-option-error"
                    data-code={error}
                  >
                    {error === "too_long"
                      ? texts.tooLong({ max: LIMITS.formOptionLength })
                      : error === "invalid" && repeatsOption(options, index)
                        ? texts.optionInvalid
                        : messages.fieldErrors[error]}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={full}
            onClick={() => set([...options, ""], [...rows, crypto.randomUUID()])}
            data-testid="form-option-add"
          >
            <Plus aria-hidden="true" />
            {texts.addOption}
          </Button>
        </div>
      </FocusKeeper>
      {listError !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="form-options-error" data-code={listError}>
          {listError === "too_short" || listError === "required"
            ? texts.optionsTooShort({ min: LIMITS.formOptionsMin })
            : listError === "too_long"
              ? texts.optionsFull({ max: LIMITS.formOptionsMax })
              : messages.fieldErrors[listError]}
        </p>
      )}
    </fieldset>
  );
}
