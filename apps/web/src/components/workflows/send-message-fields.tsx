import { useQuery } from "@tanstack/react-query";
import { useId, useRef } from "react";
import { FormField } from "@/components/form/form-field";
import { ErrorNote } from "@/components/layout/error-note";
import { MemberPicker } from "@/components/members/member-picker";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { LIMITS } from "@/constants/limits";
import type { FieldErrorCode } from "@/lib/api/errors";
import { codeReader } from "@/lib/markdown-syntax";
import { memberQueries } from "@/lib/queries/members";
import { hasFormulas } from "@/lib/spaces";
import {
  destinationOf,
  hasMessage,
  type MessageStep,
  problemAt,
  sendableChannels,
  stepTextField,
  storedStepText,
  variableLabel,
  variablesAt,
  withDestination,
} from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowDestination, WorkflowStep } from "@/types";
import { InsertVariable } from "./insert-variable";
import type { StepContext } from "./step-context";
import { useOwnChannels } from "./use-own-channels";
import { useVariableNames } from "./use-variable-names";

interface SendMessageFieldsProps {
  step: MessageStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
  // A form sends its title and its introduction instead of a text: it has the destination alone.
  withText?: boolean;
}

const VARIABLE = "variable:";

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
  const { space, problems } = context;
  const names = useVariableNames(context.trigger);
  const withMessage = hasMessage(context.trigger.kind);
  const to = step.to;
  // The field shows `@channel` by name; the step stores what it stands for.
  const codeOf = codeReader(hasFormulas(space));
  const text = stepTextField(step.type === "form" ? "" : (step.text ?? ""), codeOf);
  const store = (field: string) =>
    onChange(step.type === "form" ? step : { ...step, text: storedStepText(field, context.mentionChannel, codeOf) });
  const textRef = useRef<HTMLTextAreaElement>(null);
  const memberLegend = useId();
  const variables = variablesAt(context.trigger, context.root, step.id);
  // A message goes to a member a variable holds, as a direct message, or into a channel a variable holds.
  const destinationVariables = variables.filter(
    (variable) => variable.type === "member" || variable.type === "channel",
  );
  const own = useOwnChannels(space);
  const memberId = to?.kind === "member" ? to.memberId : undefined;
  const chosen = useQuery({ ...memberQueries.one(space.id, memberId ?? ""), enabled: memberId !== undefined });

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
  const channels = own === undefined ? undefined : sendableChannels(own, conversationId);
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
                const label = variableLabel(variable.name, names, stepNames, false, context.root);
                return (
                  <option key={variable.name} value={`${VARIABLE}${variable.name}`}>
                    {variable.type === "channel" ? texts.channelVariable({ label }) : texts.variable({ label })}
                  </option>
                );
              })}
              {to?.kind === "variable" && !variableKnown && (
                <option value={choice}>
                  {texts.variable({ label: variableLabel(to.variable ?? "", names, stepNames, false, context.root) })}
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
                  ? texts.tooLong({ max: LIMITS.messageLength })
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
            <InsertVariable
              field={textRef}
              text={text}
              onChange={store}
              variables={variables}
              trigger={context.trigger}
              root={context.root}
              testId="step"
            />
          </div>
        </>
      )}
    </div>
  );
}
