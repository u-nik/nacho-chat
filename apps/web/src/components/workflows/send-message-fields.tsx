import { useQuery } from "@tanstack/react-query";
import { Braces } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { FormField } from "@/components/form/form-field";
import { ErrorNote } from "@/components/layout/error-note";
import { MemberPicker } from "@/components/members/member-picker";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { LIMITS } from "@/constants/limits";
import type { FieldErrorCode } from "@/lib/api/errors";
import { conversationQueries } from "@/lib/queries/conversations";
import { memberQueries } from "@/lib/queries/members";
import {
  destinationOf,
  hasMessage,
  insertText,
  placeholderFor,
  problemAt,
  stepTextField,
  storedStepText,
  variableLabel,
  variableLabels,
  variablesAt,
  withDestination,
} from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { ConversationList, WorkflowDestination, WorkflowStep } from "@/types";
import type { StepContext } from "./step-context";

interface SendMessageFieldsProps {
  step: WorkflowStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
  // A form sends its title and its introduction instead of a text: it has the destination alone.
  withText?: boolean;
}

const VARIABLE = "variable:";

// The person's channels that can take the bot: those they belong to, not archived (3.25).
const selectChannels = (list: ConversationList) =>
  list.items
    .filter(
      (entry) =>
        (entry.kind === "public" || entry.kind === "private") && entry.membership !== null && entry.archivedAt === null,
    )
    .map((entry) => ({ id: entry.id, name: entry.name ?? "" }))
    .sort((a, b) => a.name.localeCompare(b.name));

// The destination as one choice: a kind, or a variable that holds a member or a channel.
function choiceOf(to: WorkflowDestination | undefined): string {
  if (to === undefined) {
    return "";
  }
  return to.kind === "variable" ? `${VARIABLE}${to.variable ?? ""}` : to.kind;
}

// "Send a message": where it goes (the run's channel, the thread of the message that started it, another channel,
// whoever started the run, a member, a member or a channel a variable holds) and its text, Markdown with placeholders
// as text. "Insert variable" writes the placeholder of one that is available here at the cursor. A step with buttons
// has these fields as well, a form the destination.
export function SendMessageFields({ step, path, context, onChange, withText = true }: SendMessageFieldsProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.sendMessage;
  const stepNames = messages.workflows.editor.stepVariableNames;
  const fieldTypes = messages.workflows.editor.formStep.types;
  const { space, problems } = context;
  const names = variableLabels(
    context.trigger.kind,
    messages.workflows.editor.variableNames,
    messages.workflows.editor.triggerMemberNames,
  );
  const withMessage = hasMessage(context.trigger.kind);
  const to = step.to;
  // The field shows `@channel` by name; the step stores what it stands for.
  const text = stepTextField(step.type === "form" ? "" : (step.text ?? ""));
  const store = (field: string) =>
    onChange(step.type === "form" ? step : { ...step, text: storedStepText(field, context.mentionChannel) });
  const textRef = useRef<HTMLTextAreaElement>(null);
  const memberLegend = useId();
  // Where the caret goes once the placeholder is in the field and the menu has closed.
  const inserted = useRef<number | null>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const variables = variablesAt(context.trigger, context.root, step.id);
  // A message goes to a member a variable holds, as a direct message, or into a channel a variable holds.
  const destinationVariables = variables.filter(
    (variable) => variable.type === "member" || variable.type === "channel",
  );
  const { data: channels } = useQuery({
    ...conversationQueries.list(space.id),
    enabled: false,
    select: selectChannels,
  });
  const memberId = to?.kind === "member" ? to.memberId : undefined;
  const chosen = useQuery({ ...memberQueries.one(space.id, memberId ?? ""), enabled: memberId !== undefined });

  useEffect(() => {
    if (caret !== null) {
      textRef.current?.focus();
      textRef.current?.setSelectionRange(caret, caret);
      setCaret(null);
    }
  }, [caret]);

  const setTo = (next: WorkflowDestination) => onChange(withDestination(step, next, variables));
  const choose = (value: string) => {
    if (value.startsWith(VARIABLE)) {
      setTo({ kind: "variable", variable: value.slice(VARIABLE.length) });
      return;
    }
    const kind = (["run_channel", "thread", "channel", "member"] as const).find((candidate) => candidate === value);
    if (kind !== undefined) {
      setTo(destinationOf(kind, to));
    }
  };
  const insert = (name: string) => {
    const field = textRef.current;
    const at = insertText(
      text,
      field?.selectionStart ?? text.length,
      field?.selectionEnd ?? text.length,
      placeholderFor(name),
    );
    inserted.current = at.caret;
    store(at.text);
  };
  const message = (code: FieldErrorCode | null, invalid: string) =>
    code === null ? null : code === "invalid" ? invalid : messages.fieldErrors[code];

  const choice = choiceOf(to);
  const variableKnown = destinationVariables.some((variable) => `${VARIABLE}${variable.name}` === choice);
  const kindError = problemAt(problems, `${path}.to.kind`);
  const toError = problemAt(problems, `${path}.to`) ?? kindError;
  const channelError = problemAt(problems, `${path}.to.conversationId`);
  const memberError = problemAt(problems, `${path}.to.memberId`);
  const variableError = problemAt(problems, `${path}.to.variable`);
  const textError = problemAt(problems, `${path}.text`);
  const conversationId = to?.kind === "channel" ? to.conversationId : undefined;
  const listed = channels?.some((channel) => channel.id === conversationId) ?? false;

  return (
    <div className="flex flex-col gap-4" data-testid="send-message-fields">
      <FormField
        label={texts.to}
        error={
          toError === null && variableError === null
            ? null
            : message(
                toError ?? variableError,
                kindError !== null && to?.kind === "thread" ? texts.threadInvalid : texts.variableInvalid,
              )
        }
        errorCode={toError ?? variableError}
        testId="step-destination"
      >
        {(control) => (
          <div className="max-w-sm">
            <NativeSelect
              {...control}
              value={choice}
              onChange={(event) => choose(event.target.value)}
              data-testid="step-destination"
            >
              {to === undefined && <option value="">{texts.chooseDestination}</option>}
              <option value="run_channel">{texts.runChannel}</option>
              {(withMessage || to?.kind === "thread") && <option value="thread">{texts.thread}</option>}
              <option value="channel">{texts.channel}</option>
              {destinationVariables.map((variable) => {
                const label = variableLabel(variable.name, names, stepNames, context.root);
                return (
                  <option key={variable.name} value={`${VARIABLE}${variable.name}`}>
                    {variable.type === "channel" ? texts.channelVariable(label) : texts.variable(label)}
                  </option>
                );
              })}
              {to?.kind === "variable" && !variableKnown && (
                <option value={choice}>
                  {texts.variable(variableLabel(to.variable ?? "", names, stepNames, context.root))}
                </option>
              )}
              <option value="member">{texts.member}</option>
            </NativeSelect>
          </div>
        )}
      </FormField>
      {to?.kind === "channel" && (
        <FormField
          label={texts.channelLabel}
          error={message(channelError, texts.channelInvalid)}
          errorCode={channelError}
          testId="step-channel"
        >
          {(control) => (
            <div className="max-w-sm">
              <NativeSelect
                {...control}
                value={conversationId ?? ""}
                onChange={(event) =>
                  setTo(
                    event.target.value === ""
                      ? { kind: "channel" }
                      : { kind: "channel", conversationId: event.target.value },
                  )
                }
                data-testid="step-channel"
              >
                <option value="">{texts.chooseChannel}</option>
                {conversationId !== undefined && !listed && (
                  <option value={conversationId}>{context.names.channel(conversationId) ?? texts.hiddenChannel}</option>
                )}
                {channels?.map((channel) => (
                  <option key={channel.id} value={channel.id}>
                    #{channel.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
        </FormField>
      )}
      {to?.kind === "member" && (
        <fieldset aria-labelledby={memberLegend} className="flex min-w-0 flex-col gap-2" data-testid="step-member">
          <p id={memberLegend} className="text-label">
            {texts.memberLabel}
          </p>
          <MemberPicker
            space={space}
            withSelf
            selected={chosen.data === undefined ? [] : [chosen.data]}
            onToggle={(member) =>
              setTo(member.id === memberId ? { kind: "member" } : { kind: "member", memberId: member.id })
            }
            full={chosen.data !== undefined}
            none={texts.noMembers}
            noneTestId="step-member-none"
          />
          {chosen.isError && <ErrorNote error={chosen.error} testId="step-member-load-error" />}
          {memberError !== null && (
            <p
              role="alert"
              className="text-caption text-danger"
              data-testid="step-member-error"
              data-code={memberError}
            >
              {message(memberError, texts.memberInvalid)}
            </p>
          )}
        </fieldset>
      )}
      {withText && (
        <>
          <FormField
            label={texts.text}
            hint={texts.textHint}
            error={
              textError === null
                ? null
                : textError === "too_long"
                  ? texts.tooLong(LIMITS.messageLength)
                  : message(textError, texts.textInvalid)
            }
            errorCode={textError}
            testId="step-text"
          >
            {(control) => (
              <Textarea
                {...control}
                ref={textRef}
                value={text}
                onChange={(event) => store(event.target.value)}
                rows={4}
                data-testid="step-text"
              />
            )}
          </FormField>
          <div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary" size="sm" data-testid="step-insert-variable">
                  <Braces aria-hidden="true" />
                  {texts.insert}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-w-xs"
                onCloseAutoFocus={(event) => {
                  // The placeholder is in the field: writing goes on there, behind it.
                  if (inserted.current !== null) {
                    event.preventDefault();
                    setCaret(inserted.current);
                    inserted.current = null;
                  }
                }}
                data-testid="step-variables"
              >
                <DropdownMenuLabel>{texts.variables}</DropdownMenuLabel>
                {variables.map((variable) => (
                  <DropdownMenuItem
                    key={variable.name}
                    onSelect={() => insert(variable.name)}
                    data-testid="step-variable"
                    data-name={variable.name}
                    data-type={variable.type}
                    data-field-type={variable.field?.type}
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{variableLabel(variable.name, names, stepNames, context.root)}</span>
                      <span className="truncate font-mono text-caption text-muted">
                        {placeholderFor(variable.name)}
                      </span>
                    </span>
                    <span className="text-caption text-muted">
                      {variable.field === undefined ? texts.types[variable.type] : fieldTypes[variable.field.type]}
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </>
      )}
    </div>
  );
}
