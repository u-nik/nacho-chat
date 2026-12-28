import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { MemberPicker } from "@/components/members/member-picker";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { LIMITS } from "@/constants/limits";
import { type FieldErrorCode, fieldErrors } from "@/lib/api/errors";
import { conversationQueries } from "@/lib/queries/conversations";
import {
  ANSWER_NO,
  ANSWER_YES,
  answerOf,
  answerProblems,
  answersBody,
  answersChanged,
  emptyAnswers,
  FORM_FIELD_TYPES,
  isRequired,
} from "@/lib/workflow-forms";
import { problemAt } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { ConversationList, Form, FormAnswers, FormField as FormFieldValue, Member, Space } from "@/types";

// A channel field offers the person's channels, public and private, not archived: all their conversation list holds.
const selectChannels = (list: ConversationList) =>
  list.items
    .filter(
      (entry) =>
        (entry.kind === "public" || (entry.kind === "private" && entry.membership !== null)) &&
        entry.archivedAt === null,
    )
    .map((entry) => ({ id: entry.id, name: entry.name ?? "" }))
    .sort((a, b) => a.name.localeCompare(b.name));

interface FormAnswersFormProps {
  space: Space;
  form: Form;
  submitLabel: string;
  busyLabel: string;
  // The request is on its way, or went through: nothing is sent a second time.
  busy: boolean;
  // Why the last request failed; field errors stand at their fields.
  error: unknown;
  onSubmit: (answers: FormAnswers) => void;
}

const NONE: ReadonlySet<string> = new Set();

// Errors at the fields, the client's and the server's, show only after the first attempt to send.
export function FormAnswersForm({ space, form, submitLabel, busyLabel, busy, error, onSubmit }: FormAnswersFormProps) {
  const messages = useMessages();
  const texts = messages.workflows.answers;
  const [answers, setAnswers] = useState<Record<string, string>>(() => emptyAnswers(form));
  // A Map, not an object: a field key such as `constructor` must not find an inherited property.
  const [members, setMembers] = useState<ReadonlyMap<string, Member>>(() => new Map());
  const [checked, setChecked] = useState(false);
  // The fields changed since the last error: the server's error at such a field no longer holds, the others' do.
  const [edited, setEdited] = useState<{ error: unknown; keys: ReadonlySet<string> }>({ error: null, keys: NONE });
  const editedKeys = edited.error === error ? edited.keys : NONE;
  const formRef = useRef<HTMLFormElement>(null);
  useFormDialogGuard({ dirty: answersChanged(form, answers), busy });
  const local = answerProblems(form, answers);
  const server = fieldErrors(error).filter((entry) => entry.field === "answers" || entry.field.startsWith("answers."));
  const problemOf = (key: string): FieldErrorCode | null =>
    checked
      ? (problemAt(local, `answers.${key}`) ?? (editedKeys.has(key) ? null : problemAt(server, `answers.${key}`)))
      : null;
  // An error on the answers as a whole or on a key the form does not have: the form changed since it was read.
  const keys = new Set(form.fields.map((field) => `answers.${field.key}`));
  const changed = server.some((entry) => !keys.has(entry.field));
  const shownError = error != null && server.length === 0 && editedKeys.size === 0 ? error : null;

  // Only a form that arrives in an open dialog: on opening, the dialog focuses the field itself, after the menu closed.
  useEffect(() => {
    const element = formRef.current;
    const dialog = element?.closest<HTMLElement>('[role="dialog"]');
    if (element && dialog?.contains(document.activeElement) && !element.contains(document.activeElement)) {
      element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
  }, []);

  const set = (key: string, value: string) => {
    setEdited((current) => ({ error, keys: new Set(current.error === error ? current.keys : NONE).add(key) }));
    setAnswers((current) => ({ ...current, [key]: value }));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (busy || local.length > 0) {
      return;
    }
    onSubmit(answersBody(form, answers));
  };

  return (
    <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-6" data-testid="form-answers">
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
        {form.fields.map((field, index) => (
          <AnswerField
            key={field.key}
            space={space}
            field={field}
            first={index === 0}
            value={answerOf(answers, field.key)}
            member={members.get(field.key) ?? null}
            problem={problemOf(field.key)}
            onChange={(value) => set(field.key, value)}
            onMember={(member) => {
              setMembers((current) => {
                const next = new Map(current);
                if (member === null) {
                  next.delete(field.key);
                } else {
                  next.set(field.key, member);
                }
                return next;
              });
              set(field.key, member?.id ?? "");
            }}
          />
        ))}
      </fieldset>
      {changed && (
        <p role="alert" className="text-caption text-danger" data-testid="form-answers-changed">
          {texts.changed}
        </p>
      )}
      {shownError !== null && <ErrorNote error={shownError} testId="form-answers-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton busy={busy} label={submitLabel} busyLabel={busyLabel} data-testid="form-answers-submit" />
      </DialogFooter>
    </form>
  );
}

interface AnswerFieldProps {
  space: Space;
  field: FormFieldValue;
  // The first field takes focus when the dialog opens.
  first: boolean;
  value: string;
  member: Member | null;
  problem: FieldErrorCode | null;
  onChange: (value: string) => void;
  onMember: (member: Member | null) => void;
}

// One field of a form with the control of its type.
function AnswerField({ space, field, first, value, member, problem, onChange, onMember }: AnswerFieldProps) {
  const messages = useMessages();
  const texts = messages.workflows.answers;
  const required = isRequired(field);
  const note = required ? undefined : texts.optional;
  const hint = field.hint === undefined || field.hint === "" ? undefined : field.hint;
  const testId = `form-answer-${field.key}`;
  const autofocus = first ? { "data-autofocus": true } : {};
  const legend = useId();
  const checkboxId = useId();
  const { data: channels } = useQuery({
    ...conversationQueries.list(space.id),
    enabled: false,
    select: selectChannels,
  });
  const error = (() => {
    switch (problem) {
      case null:
        return null;
      case "too_long":
        return texts.tooLong({ max: field.type === "long_text" ? LIMITS.formLongTextLength : LIMITS.formTextLength });
      case "required":
        return field.type === "checkbox" ? texts.checkboxRequired : messages.fieldErrors.required;
      case "invalid":
        switch (field.type) {
          case "select":
            return texts.optionInvalid;
          case "date":
            return texts.dateInvalid;
          case "member":
            return texts.memberInvalid;
          case "channel":
            return texts.channelInvalid;
          default:
            return messages.fieldErrors.invalid;
        }
      default:
        return messages.fieldErrors[problem];
    }
  })();

  if (!FORM_FIELD_TYPES.includes(field.type)) {
    return (
      <div className="flex flex-col gap-1" data-testid={testId} data-type={field.type}>
        <p className="text-label">{field.label}</p>
        <p className="text-caption text-muted">{texts.unknownType}</p>
      </div>
    );
  }
  if (field.type === "checkbox") {
    const errorId = `${checkboxId}-error`;
    const hintId = `${checkboxId}-hint`;
    const describedBy = [error === null ? null : errorId, hint === undefined ? null : hintId].filter(Boolean).join(" ");
    return (
      <div className="flex flex-col gap-1" data-testid={testId} data-type={field.type}>
        <div className="flex items-center gap-3">
          <Checkbox
            id={checkboxId}
            checked={value === ANSWER_YES}
            onCheckedChange={(state) => onChange(state === true ? ANSWER_YES : ANSWER_NO)}
            aria-invalid={error === null ? undefined : true}
            aria-describedby={describedBy === "" ? undefined : describedBy}
            data-testid={`${testId}-input`}
            {...autofocus}
          />
          <label
            htmlFor={checkboxId}
            className="flex min-h-10 items-center gap-2 text-label pointer-coarse:min-h-touch"
          >
            {field.label}
            {note !== undefined && <span className="text-caption text-muted">({note})</span>}
          </label>
        </div>
        {hint !== undefined && (
          <p id={hintId} className="text-caption text-muted">
            {hint}
          </p>
        )}
        {error !== null && (
          <p
            id={errorId}
            role="alert"
            className="text-caption text-danger"
            data-testid={`${testId}-input-error`}
            data-code={problem ?? undefined}
          >
            {error}
          </p>
        )}
      </div>
    );
  }
  if (field.type === "member") {
    return (
      <fieldset
        aria-labelledby={legend}
        aria-invalid={error === null ? undefined : true}
        className="flex min-w-0 flex-col gap-2"
        data-testid={testId}
        data-type={field.type}
      >
        <p id={legend} className="flex items-center gap-2 text-label">
          {field.label}
          {note !== undefined && <span className="text-caption text-muted">({note})</span>}
        </p>
        {hint !== undefined && <p className="text-caption text-muted">{hint}</p>}
        <MemberPicker
          space={space}
          withSelf
          selected={member === null ? [] : [member]}
          onToggle={(toggled) => onMember(toggled.id === member?.id ? null : toggled)}
          none={texts.noMembers}
          noneTestId={`${testId}-none`}
        />
        {error !== null && (
          <p
            role="alert"
            className="text-caption text-danger"
            data-testid={`${testId}-input-error`}
            data-code={problem ?? undefined}
          >
            {error}
          </p>
        )}
      </fieldset>
    );
  }
  return (
    <div data-testid={testId} data-type={field.type}>
      <FormField
        label={field.label}
        note={note}
        hint={hint}
        error={error}
        errorCode={problem}
        testId={`${testId}-input`}
      >
        {(control) => {
          switch (field.type) {
            case "long_text":
              return (
                <Textarea
                  {...control}
                  value={value}
                  onChange={(event) => onChange(event.target.value)}
                  rows={4}
                  data-testid={`${testId}-input`}
                  {...autofocus}
                />
              );
            case "select":
              return (
                <NativeSelect
                  {...control}
                  value={value}
                  onChange={(event) => onChange(event.target.value)}
                  data-testid={`${testId}-input`}
                  {...autofocus}
                >
                  <option value="">{texts.chooseOption}</option>
                  {(field.options ?? []).map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </NativeSelect>
              );
            case "date":
              return (
                <Input
                  {...control}
                  type="date"
                  value={value}
                  onChange={(event) => onChange(event.target.value)}
                  className="max-w-xs"
                  data-testid={`${testId}-input`}
                  {...autofocus}
                />
              );
            case "channel":
              return (
                <NativeSelect
                  {...control}
                  value={value}
                  onChange={(event) => onChange(event.target.value)}
                  data-testid={`${testId}-input`}
                  {...autofocus}
                >
                  <option value="">{texts.chooseChannel}</option>
                  {channels?.map((channel) => (
                    <option key={channel.id} value={channel.id}>
                      #{channel.name}
                    </option>
                  ))}
                </NativeSelect>
              );
            default:
              return (
                <Input
                  {...control}
                  value={value}
                  onChange={(event) => onChange(event.target.value)}
                  maxLength={LIMITS.formTextLength * 2}
                  autoComplete="off"
                  data-testid={`${testId}-input`}
                  {...autofocus}
                />
              );
          }
        }}
      </FormField>
    </div>
  );
}
