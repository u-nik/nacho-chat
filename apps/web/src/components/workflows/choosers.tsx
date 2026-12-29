import { useQueries } from "@tanstack/react-query";
import { useId } from "react";
import { FormField } from "@/components/form/form-field";
import { ErrorNote } from "@/components/layout/error-note";
import { MemberPicker } from "@/components/members/member-picker";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { LIMITS } from "@/constants/limits";
import { CHOOSER_KINDS } from "@/constants/workflows";
import { memberQueries } from "@/lib/queries/members";
import {
  chooserKindsOffered,
  choosersOf,
  problemAt,
  problemUnder,
  sendsDirect,
  variableLabel,
  variablesAt,
} from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Member, WorkflowChoosers, WorkflowStep, WorkflowTrigger } from "@/types";
import type { AnsweredStep, StepContext } from "./step-context";
import { useVariableNames } from "./use-variable-names";

interface ChoosersProps {
  step: AnsweredStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
  // What the field is called: who may choose a button, who may fill in a form.
  label: string;
  // What it says in a direct message, where its person answers.
  direct: string;
  // Sets who may answer back to everybody, the only choice a direct message allows.
  reset: string;
}

// Who may choose (or fill in a form): everybody in the conversation, whoever started the run, or members the step names
// and those member variables hold that are available at the step, together up to the most a message names. A direct
// message goes to one person, who chooses: there it asks nothing. Nobody starts the run of a schedule: "whoever started
// the run" is offered only where the trigger has somebody, or where the step names it already, so that it can be
// changed.
export function Choosers({ step, path, context, onChange, label, direct, reset }: ChoosersProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.sendButtons;
  const { space, problems } = context;
  const legend = useId();
  const choosers: WorkflowChoosers = step.choosers ?? { kind: "everyone" };
  const memberIds = choosers.memberIds ?? [];
  const chosenVariables = choosers.variables ?? [];
  const count = memberIds.length + chosenVariables.length;
  const full = count >= LIMITS.choosersPerMessage;
  const available = variablesAt(context.trigger, context.root, step.id);
  const memberVariables = available.filter((variable) => variable.type === "member");
  const kinds = chooserKindsOffered(memberVariables, choosers.kind);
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
  const names = useVariableNames(context.trigger);
  const starter = triggerMembers[context.trigger.kind] ?? texts.chooserKinds.starter;
  const stepNames = messages.workflows.editor.stepVariableNames;

  if (sendsDirect(step.to, available)) {
    return (
      <div className="flex flex-col gap-1" data-testid="step-choosers" data-direct="true">
        <p className="text-label">{label}</p>
        {kindError === null ? (
          <p className="text-caption text-muted" data-testid="step-choosers-direct">
            {direct}
          </p>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <p
              role="alert"
              className="text-caption text-danger"
              data-testid="step-choosers-error"
              data-code={kindError}
            >
              {direct}
            </p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => set({ kind: "everyone" })}
              data-testid="step-choosers-reset"
            >
              {reset}
            </Button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-testid="step-choosers" data-direct="false">
      <FormField
        label={label}
        error={
          kindError === null
            ? null
            : kindError === "not_allowed"
              ? direct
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
                        {variableLabel(name, names, stepNames, false, context.root)}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <p className="text-caption text-muted" data-testid="step-choosers-count">
            {texts.choosersCount({ count, max: LIMITS.choosersPerMessage })}
          </p>
        </fieldset>
      )}
      {listError !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="step-choosers-error" data-code={listError}>
          {listError === "too_long"
            ? texts.choosersFull({ max: LIMITS.choosersPerMessage })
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
