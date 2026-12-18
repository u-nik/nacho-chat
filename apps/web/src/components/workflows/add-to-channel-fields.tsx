import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { FormField } from "@/components/form/form-field";
import { ErrorNote } from "@/components/layout/error-note";
import { MemberPicker } from "@/components/members/member-picker";
import { NativeSelect } from "@/components/ui/native-select";
import type { FieldErrorCode } from "@/lib/api/errors";
import { memberQueries } from "@/lib/queries/members";
import { problemAt, problemUnder, variableLabel, variableLabels, variablesAt } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowStep } from "@/types";
import type { StepContext } from "./step-context";
import { useOwnChannels } from "./use-own-channels";

type AddToChannelStep = Extract<WorkflowStep, { type: "add_to_channel" }>;

interface AddToChannelFieldsProps {
  step: AddToChannelStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
}

const VARIABLE = "variable:";
const NAMED = "member";

// "Add to a channel": whom, a member a variable holds or one from the member picker, and where, the channel of the run or
// another channel the person belongs to (specification 3.25). Publishing lets the bot into that channel.
export function AddToChannelFields({ step, path, context, onChange }: AddToChannelFieldsProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.addToChannel;
  const names = variableLabels(
    context.trigger,
    messages.workflows.editor.variableNames,
    messages.workflows.editor.triggerMemberNames,
    messages.workflows.editor.dataVariableName,
  );
  const stepNames = messages.workflows.editor.stepVariableNames;
  const memberLegend = useId();
  const { space, problems } = context;
  const member = step.member;
  const channel = step.channel;
  const memberVariables = variablesAt(context.trigger, context.root, step.id).filter(
    (variable) => variable.type === "member",
  );
  const choice = member === undefined ? "" : member.kind === "variable" ? `${VARIABLE}${member.variable ?? ""}` : NAMED;
  const known = memberVariables.some((variable) => `${VARIABLE}${variable.name}` === choice);
  const memberId = member?.kind === "member" ? member.memberId : undefined;
  const chosen = useQuery({ ...memberQueries.one(space.id, memberId ?? ""), enabled: memberId !== undefined });
  const channels = useOwnChannels(space);
  const conversationId = channel?.kind === "channel" ? channel.conversationId : undefined;
  const listed = channels?.some((entry) => entry.id === conversationId) ?? false;
  const message = (code: FieldErrorCode | null, invalid: string) =>
    code === null ? null : code === "invalid" ? invalid : messages.fieldErrors[code];
  const whoError = problemAt(problems, `${path}.member`) ?? problemUnder(problems, `${path}.member.variable`);
  const memberError = problemAt(problems, `${path}.member.memberId`);
  const whereError = problemAt(problems, `${path}.channel`) ?? problemAt(problems, `${path}.channel.kind`);
  const channelError = problemAt(problems, `${path}.channel.conversationId`);

  return (
    <div className="flex flex-col gap-4" data-testid="add-to-channel-fields">
      <FormField
        label={texts.who}
        error={message(whoError, texts.variableInvalid)}
        errorCode={whoError}
        testId="add-who"
      >
        {(control) => (
          <div className="max-w-sm">
            <NativeSelect
              {...control}
              value={choice}
              onChange={(event) => {
                const value = event.target.value;
                onChange({
                  ...step,
                  member: value.startsWith(VARIABLE)
                    ? { kind: "variable", variable: value.slice(VARIABLE.length) }
                    : { kind: "member" },
                });
              }}
              data-testid="add-who"
            >
              {member === undefined && <option value="">{texts.chooseWho}</option>}
              {memberVariables.map((variable) => (
                <option key={variable.name} value={`${VARIABLE}${variable.name}`}>
                  {variableLabel(variable.name, names, stepNames)}
                </option>
              ))}
              {member?.kind === "variable" && !known && (
                <option value={choice}>{variableLabel(member.variable ?? "", names, stepNames)}</option>
              )}
              <option value={NAMED}>{texts.member}</option>
            </NativeSelect>
          </div>
        )}
      </FormField>
      {member?.kind === "member" && (
        <fieldset aria-labelledby={memberLegend} className="flex min-w-0 flex-col gap-2" data-testid="add-member">
          <p id={memberLegend} className="text-label">
            {texts.memberLabel}
          </p>
          <MemberPicker
            space={space}
            withSelf
            selected={chosen.data === undefined ? [] : [chosen.data]}
            onToggle={(picked) =>
              onChange({
                ...step,
                member: picked.id === memberId ? { kind: "member" } : { kind: "member", memberId: picked.id },
              })
            }
            full={chosen.data !== undefined}
            none={messages.workflows.editor.sendMessage.noMembers}
            noneTestId="add-member-none"
          />
          {chosen.isError && <ErrorNote error={chosen.error} testId="add-member-load-error" />}
          {memberError !== null && (
            <p role="alert" className="text-caption text-danger" data-testid="add-member-error" data-code={memberError}>
              {message(memberError, texts.memberInvalid)}
            </p>
          )}
        </fieldset>
      )}
      <FormField
        label={texts.where}
        hint={texts.whereHint}
        error={message(whereError, messages.fieldErrors.invalid)}
        errorCode={whereError}
        testId="add-where"
      >
        {(control) => (
          <div className="max-w-sm">
            <NativeSelect
              {...control}
              value={channel?.kind ?? ""}
              onChange={(event) => {
                const kind = (["run_channel", "channel"] as const).find(
                  (candidate) => candidate === event.target.value,
                );
                if (kind !== undefined && kind !== channel?.kind) {
                  onChange({ ...step, channel: { kind } });
                }
              }}
              data-testid="add-where"
            >
              {channel === undefined && <option value="">{texts.chooseWhere}</option>}
              <option value="run_channel">{texts.runChannel}</option>
              <option value="channel">{texts.channel}</option>
            </NativeSelect>
          </div>
        )}
      </FormField>
      {channel?.kind === "channel" && (
        <FormField
          label={texts.channelLabel}
          error={message(channelError, messages.workflows.editor.sendMessage.channelInvalid)}
          errorCode={channelError}
          testId="add-channel"
        >
          {(control) => (
            <div className="max-w-sm">
              <NativeSelect
                {...control}
                value={conversationId ?? ""}
                onChange={(event) =>
                  onChange({
                    ...step,
                    channel:
                      event.target.value === ""
                        ? { kind: "channel" }
                        : { kind: "channel", conversationId: event.target.value },
                  })
                }
                data-testid="add-channel"
              >
                <option value="">{texts.chooseChannel}</option>
                {conversationId !== undefined && !listed && (
                  <option value={conversationId}>
                    {context.names.channel(conversationId) ?? messages.workflows.editor.sendMessage.hiddenChannel}
                  </option>
                )}
                {channels?.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    #{entry.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
        </FormField>
      )}
    </div>
  );
}
