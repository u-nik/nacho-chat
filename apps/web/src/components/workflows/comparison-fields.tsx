import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useId } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { MemberPicker } from "@/components/members/member-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { COMPARISON_VALUE_INPUT_MAX_LENGTH, LIMITS } from "@/constants/limits";
import { IDENTITY_COMPARISONS, TEXT_COMPARISONS } from "@/constants/workflows";
import type { FieldErrorCode } from "@/lib/api/errors";
import {
  comparedWith,
  isCompared,
  type Operator,
  operatorsFor,
  typeOf,
  withOperator,
  withVariable,
} from "@/lib/comparisons";
import { memberQueries } from "@/lib/queries/members";
import { problemAt, type Variable, variableLabel, variableLabels } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowStep } from "@/types";
import type { StepContext } from "./step-context";
import { useOwnChannels } from "./use-own-channels";

type Comparison = NonNullable<Extract<WorkflowStep, { type: "condition" }>["conditions"]>[number];

interface ComparisonFieldsProps {
  comparison: Comparison;
  index: number;
  path: string;
  // The variables available at the step.
  available: readonly Variable[];
  context: StepContext;
  // The first field of the row, which takes focus when the row above it goes.
  firstRef: (element: HTMLSelectElement | null) => void;
  onChange: (comparison: Comparison) => void;
  onRemove: () => void;
}

// One comparison: the variable, the comparisons its type has, and what it compares with: a text field, the member picker
// or the channel picker (specification 3.25).
export function ComparisonFields({
  comparison,
  index,
  path,
  available,
  context,
  firstRef,
  onChange,
  onRemove,
}: ComparisonFieldsProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.condition;
  const names = variableLabels(
    context.trigger,
    messages.workflows.editor.variableNames,
    messages.workflows.editor.triggerMemberNames,
    messages.workflows.editor.dataVariableName,
  );
  const stepNames = messages.workflows.editor.stepVariableNames;
  const position = index + 1;
  const errorId = useId();
  const memberLegend = useId();
  const compared = available.filter((variable) => isCompared(variable.type));
  const type = typeOf(comparison.variable, available);
  const known = compared.some((variable) => variable.name === comparison.variable);
  const operators: readonly Operator[] =
    type === null ? [...TEXT_COMPARISONS, ...IDENTITY_COMPARISONS] : operatorsFor(type);
  const wants = comparedWith(comparison.operator, type);
  const channels = useOwnChannels(context.space);
  const memberId = comparison.memberId;
  const chosen = useQuery({
    ...memberQueries.one(context.space.id, memberId ?? ""),
    enabled: memberId !== undefined && wants === "member",
  });
  const { problems } = context;
  const variableError = problemAt(problems, `${path}.variable`);
  const operatorError = problemAt(problems, `${path}.operator`);
  const valueError =
    problemAt(problems, `${path}.value`) ??
    problemAt(problems, `${path}.memberId`) ??
    problemAt(problems, `${path}.conversationId`);
  const code: FieldErrorCode | null = variableError ?? operatorError ?? valueError;
  const error =
    code === null
      ? null
      : variableError === "invalid"
        ? texts.variableInvalid
        : operatorError === "invalid"
          ? texts.operatorInvalid
          : code === "too_long"
            ? texts.tooLong(LIMITS.comparisonValueLength)
            : code === "invalid"
              ? wants === "channel"
                ? texts.channelInvalid
                : texts.memberInvalid
              : messages.fieldErrors[code];
  const describedBy = code === null ? undefined : errorId;
  const conversationId = comparison.conversationId;
  const listed = channels?.some((channel) => channel.id === conversationId) ?? false;

  return (
    <li
      className="flex flex-col gap-2 rounded-control border border-border p-3"
      data-testid="condition"
      data-index={index}
    >
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <NativeSelect
            ref={firstRef}
            value={comparison.variable}
            onChange={(event) => onChange(withVariable(comparison, event.target.value, available))}
            aria-label={texts.variable(position)}
            aria-invalid={variableError === null ? undefined : true}
            aria-describedby={describedBy}
            className="min-w-48 flex-1"
            data-testid="condition-variable"
          >
            {comparison.variable === "" && <option value="">{texts.chooseVariable}</option>}
            {compared.map((variable) => (
              <option key={variable.name} value={variable.name}>
                {variableLabel(variable.name, names, stepNames, variable.output)}
              </option>
            ))}
            {comparison.variable !== "" && !known && (
              <option value={comparison.variable}>{variableLabel(comparison.variable, names, stepNames)}</option>
            )}
          </NativeSelect>
          <NativeSelect
            value={comparison.operator}
            onChange={(event) => {
              const operator = operators.find((candidate) => candidate === event.target.value);
              if (operator !== undefined) {
                onChange(withOperator(comparison, operator, available));
              }
            }}
            aria-label={texts.operator(position)}
            aria-invalid={operatorError === null ? undefined : true}
            aria-describedby={describedBy}
            className="w-48"
            data-testid="condition-operator"
          >
            {operators.map((operator) => (
              <option key={operator} value={operator}>
                {texts.operators[operator]}
              </option>
            ))}
            {!operators.includes(comparison.operator) && (
              <option value={comparison.operator}>{texts.operators[comparison.operator]}</option>
            )}
          </NativeSelect>
          {wants === "text" && (
            <Input
              value={comparison.value ?? ""}
              onChange={(event) => onChange({ ...comparison, value: event.target.value })}
              maxLength={COMPARISON_VALUE_INPUT_MAX_LENGTH}
              aria-label={texts.value(position)}
              aria-invalid={valueError === null ? undefined : true}
              aria-describedby={describedBy}
              className="min-w-40 flex-1"
              data-testid="condition-value"
            />
          )}
          {wants === "channel" && (
            <NativeSelect
              value={conversationId ?? ""}
              onChange={(event) =>
                onChange(
                  event.target.value === ""
                    ? { variable: comparison.variable, operator: comparison.operator }
                    : {
                        variable: comparison.variable,
                        operator: comparison.operator,
                        conversationId: event.target.value,
                      },
                )
              }
              aria-label={texts.channel(position)}
              aria-invalid={valueError === null ? undefined : true}
              aria-describedby={describedBy}
              className="min-w-40 flex-1"
              data-testid="condition-channel"
            >
              <option value="">{texts.chooseChannel}</option>
              {conversationId !== undefined && !listed && (
                <option value={conversationId}>
                  {context.names.channel(conversationId) ?? messages.workflows.editor.sendMessage.hiddenChannel}
                </option>
              )}
              {channels?.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  #{channel.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={onRemove}
          aria-label={texts.remove(position)}
          data-testid="condition-remove"
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {wants === "member" && (
        <fieldset aria-labelledby={memberLegend} className="flex min-w-0 flex-col gap-2" data-testid="condition-member">
          <p id={memberLegend} className="text-label">
            {texts.member(position)}
          </p>
          <MemberPicker
            space={context.space}
            withSelf
            selected={chosen.data === undefined ? [] : [chosen.data]}
            onToggle={(member) =>
              onChange(
                member.id === memberId
                  ? { variable: comparison.variable, operator: comparison.operator }
                  : { variable: comparison.variable, operator: comparison.operator, memberId: member.id },
              )
            }
            full={chosen.data !== undefined}
            none={messages.workflows.editor.sendMessage.noMembers}
            noneTestId="condition-member-none"
          />
          {chosen.isError && <ErrorNote error={chosen.error} testId="condition-member-load-error" />}
        </fieldset>
      )}
      {error !== null && (
        <p
          id={errorId}
          role="alert"
          className="text-caption text-danger"
          data-testid="condition-row-error"
          data-code={code ?? undefined}
        >
          {error}
        </p>
      )}
    </li>
  );
}
