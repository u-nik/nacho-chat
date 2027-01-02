import { LIMITS, STEP_KEY_MAX_LENGTH } from "../constants/limits.ts";
import { WEEKDAYS } from "../constants/weekdays.ts";
import {
  BUTTON_STYLES,
  CHOOSER_KINDS,
  DELAY_UNIT_MINUTES,
  DELAY_UNITS,
  INACTIVE_REASONS,
  LAST_DAY_OF_MONTH,
  RUN_FAILURES,
  RUN_STATES,
  SCHEDULE_LATE_REFRESH_MS,
  SCHEDULE_REFRESH_AFTER_MS,
  SCHEDULE_REFRESH_MAX_MS,
  STEP_TYPES,
  TRIGGER_KINDS,
} from "../constants/workflows.ts";
import type { Messages } from "../messages/index.ts";
import type { Schema } from "../types/schema.ts";
import { type FieldErrorCode, hasErrorCode } from "./api/errors.ts";
import { botNameProblem } from "./bots.ts";
import { comparedWith, comparisonProblems, newComparison, typeOf } from "./comparisons.ts";
import type { CodeOf } from "./markdown-syntax.ts";
import { decodeMentions, encodeMentions } from "./mentions.ts";
import { can, canAddToChannel, type Standing, seesWholeSpace } from "./permissions.ts";
import { canPost } from "./posting.ts";
import { lengthOf, storedText, trimSpace } from "./text.ts";
import { textAt } from "./texts.ts";
import { iconProblem } from "./validation.ts";
import { isTimeOfDay, isZoneName } from "./wallclock.ts";
import { FORM_FILLER, formProblems, isFieldKey } from "./workflow-forms.ts";

// Workflows in the web client (specification 3.25). The checks mirror the server's and are never stricter.

type ConversationKind = Schema<"ConversationKind">;
type Workflow = Schema<"Workflow">;
type WorkflowStep = Schema<"WorkflowStep">;
type WebRequestStep = Schema<"WorkflowStepWebRequest">;
type WorkflowTrigger = Schema<"WorkflowTrigger">;
type ScheduleTrigger = Schema<"WorkflowTriggerSchedule">;
type WorkflowDestination = Schema<"WorkflowDestination">;
type WorkflowButton = Schema<"WorkflowButton">;
type WorkflowChoosers = Schema<"WorkflowChoosers">;
type WorkflowStepMember = Schema<"WorkflowStepMember">;
type WorkflowStepChannel = Schema<"WorkflowStepChannel">;
type WorkflowBranch = Schema<"WorkflowBranch">;
type Comparison = Schema<"WorkflowComparison">;
type WorkflowRunBranch = Schema<"WorkflowRunBranch">;
type WorkflowRunStep = Schema<"WorkflowRunStep">;
// A step that takes one of several ways: its branches, each with a name, comparisons and steps, and otherwise.
export type BranchStep = Extract<WorkflowStep, { type: "branch" }>;
type DelayUnit = NonNullable<Schema<"WorkflowStepDelay">["unit"]>;
// A step that sends a message: it has a destination and a text.
export type SendStep = Extract<WorkflowStep, { type: "send_message" | "send_buttons" }>;
// A step that sends a message somewhere: a form has a destination as well, and its title and introduction for a text.
export type MessageStep = SendStep | Extract<WorkflowStep, { type: "form" }>;
type InactiveReason = Schema<"WorkflowInactiveReason">;
type RunFailure = Schema<"WorkflowRunFailure">;
type TriggerVariable = Schema<"WorkflowTriggerVariable">;
type TriggerVariableType = Schema<"WorkflowTriggerVariableType">;
type Form = Schema<"Form">;
type FormFieldType = Schema<"FormFieldType">;

export type VariableType = "member" | "channel" | "time" | "text";

export interface Variable {
  name: string;
  type: VariableType;
  // Set for an output of a web request step: its name is the person's own, not one the catalogs know.
  output?: true;
  // The answer of a form: the type of its field and its label.
  field?: { type: FormFieldType; label: string };
}

// The variables that triggers provide, by the names the texts label them with.
const TRIGGER_VARIABLE_NAMES = [
  "trigger.member",
  "trigger.channel",
  "trigger.time",
  "workflow.name",
  "trigger.message.author",
  "trigger.message.text",
  "trigger.message.link",
  "trigger.emoji",
] as const;
type TriggerVariableName = (typeof TRIGGER_VARIABLE_NAMES)[number];

// What each kind of trigger provides to every step; `workflow.name` comes with every trigger. The text and the link of
// a message are texts: a run reads them when a step runs.
const TRIGGER_VARIABLES: Record<WorkflowTrigger["kind"], readonly (Variable & { name: TriggerVariableName })[]> = {
  manual: [
    { name: "trigger.member", type: "member" },
    { name: "trigger.channel", type: "channel" },
    { name: "trigger.time", type: "time" },
    { name: "workflow.name", type: "text" },
  ],
  message_posted: [
    { name: "trigger.member", type: "member" },
    { name: "trigger.message.text", type: "text" },
    { name: "trigger.message.link", type: "text" },
    { name: "trigger.channel", type: "channel" },
    { name: "trigger.time", type: "time" },
    { name: "workflow.name", type: "text" },
  ],
  reaction_added: [
    { name: "trigger.member", type: "member" },
    { name: "trigger.emoji", type: "text" },
    { name: "trigger.message.author", type: "member" },
    { name: "trigger.message.text", type: "text" },
    { name: "trigger.message.link", type: "text" },
    { name: "trigger.channel", type: "channel" },
    { name: "trigger.time", type: "time" },
    { name: "workflow.name", type: "text" },
  ],
  member_joined: [
    { name: "trigger.member", type: "member" },
    { name: "trigger.channel", type: "channel" },
    { name: "trigger.time", type: "time" },
    { name: "workflow.name", type: "text" },
  ],
  // Nobody starts a run by calling an address: there is no `trigger.member`. The declared variables come on top.
  webhook: [
    { name: "trigger.channel", type: "channel" },
    { name: "trigger.time", type: "time" },
    { name: "workflow.name", type: "text" },
  ],
  // Nobody starts a run of a schedule; `trigger.time` is the time it was planned for.
  schedule: [
    { name: "trigger.channel", type: "channel" },
    { name: "trigger.time", type: "time" },
    { name: "workflow.name", type: "text" },
  ],
};

// A variable that a call of the trigger `webhook` hands over is `trigger.data.<key>` in the steps.
export const DATA_VARIABLE = "trigger.data.";

// What a declared variable is in a step: a member, whether the call names it by its ID or by its email address, a
// channel or a text.
export function dataVariableType(type: TriggerVariableType): VariableType {
  switch (type) {
    case "member":
    case "member_email":
      return "member";
    case "channel":
      return "channel";
    case "text":
      return "text";
  }
  return "text";
}

// The variables the trigger itself provides: those of its kind, and for `webhook` each declared one that has a key, once.
function triggerVariables(trigger: WorkflowTrigger): Variable[] {
  const own: Variable[] = [...(TRIGGER_VARIABLES[trigger.kind] ?? [])];
  if (trigger.kind !== "webhook") {
    return own;
  }
  for (const variable of trigger.variables) {
    const name = `${DATA_VARIABLE}${variable.key}`;
    if (variable.key !== "" && !own.some((known) => known.name === name)) {
      own.push({ name, type: dataVariableType(variable.type) });
    }
  }
  return own;
}

// Whether a trigger starts a run on a message: a step can then reply in its thread, and the workflow reads the
// messages of the channels it is switched on in.
export function hasMessage(kind: WorkflowTrigger["kind"]): boolean {
  return kind === "message_posted" || kind === "reaction_added";
}

// A trigger of this kind as the editor starts it: without keywords or an emoji, which publishing asks for; a schedule
// every Monday at nine.
export function newTrigger(kind: WorkflowTrigger["kind"]): WorkflowTrigger {
  switch (kind) {
    case "manual":
      return { kind };
    case "message_posted":
      return { kind, keywords: [], includeReplies: false };
    case "reaction_added":
      return { kind, emoji: "" };
    case "member_joined":
      return { kind };
    case "webhook":
      return { kind, variables: [] };
    case "schedule":
      return { kind, repeat: "weekly", time: "09:00", weekdays: ["monday"] };
  }
}

// A new variable of the trigger `webhook`: a text that a call may leave out, without a key yet.
export function newTriggerVariable(): TriggerVariable {
  return { key: "", type: "text", required: false };
}

// Another repetition of a schedule keeps its time and nothing of the field of the one before: each takes only its own.
// A weekly one starts on Monday and a monthly one on the first, which the person changes; "once" has no date yet.
export function withRepeat(trigger: ScheduleTrigger, repeat: ScheduleTrigger["repeat"]): ScheduleTrigger {
  if (trigger.repeat === repeat) {
    return trigger;
  }
  const kept = { kind: trigger.kind, repeat, time: trigger.time };
  switch (repeat) {
    case "once":
      return { ...kept, date: "" };
    case "daily":
      return kept;
    case "weekly":
      return { ...kept, weekdays: ["monday"] };
    case "monthly":
      return { ...kept, dayOfMonth: 1 };
  }
}

// The labels of the variables for a trigger: `trigger.member` is somebody else for each kind, whoever started the run,
// wrote the message, reacted or joined; `trigger.time` of a schedule is the time the run was planned for; a variable a
// call hands over goes by its key.
export function variableLabels(
  trigger: WorkflowTrigger,
  labels: Messages["workflows"]["editor"]["variables"],
  members: Readonly<Partial<Record<WorkflowTrigger["kind"], string>>>,
  times: Readonly<Partial<Record<WorkflowTrigger["kind"], string>>>,
  data: (values: { key: string }) => string,
): Readonly<Record<string, string>> {
  const member = members[trigger.kind];
  const time = times[trigger.kind];
  const all: Record<string, string> = {
    ...Object.fromEntries(TRIGGER_VARIABLE_NAMES.map((name) => [name, textAt(labels, name)])),
    ...(member === undefined ? {} : { "trigger.member": member }),
    ...(time === undefined ? {} : { "trigger.time": time }),
  };
  for (const variable of triggerVariables(trigger)) {
    if (variable.name.startsWith(DATA_VARIABLE)) {
      all[variable.name] = data({ key: variable.name.slice(DATA_VARIABLE.length) });
    }
  }
  return all;
}

// The lists of steps a step holds itself: those of a step branch are its branches in their order, then otherwise.
export function innerLists(step: WorkflowStep): readonly (readonly WorkflowStep[])[] {
  switch (step.type) {
    case "branch":
      return [...step.branches.map((branch) => branch.steps), step.otherwise];
    case "send_message":
    case "send_buttons":
    case "form":
    case "delay":
    case "condition":
    case "add_reaction":
    case "add_to_channel":
    case "web_request":
      return [];
    default:
      // A type this client does not know: what it holds stays unread (`knowsWorkflow`).
      return [];
  }
}

// Whether this client knows the trigger and every step of a workflow by its kind. One it does not know, a newer version
// saved: the editor could only lose it, so it does not open the workflow. A value it does not know within a kind, it
// keeps and sends back as it came; what the server does not know either, the server says (`newer_version`).
export function knowsWorkflow(workflow: Pick<Workflow, "trigger" | "steps">): boolean {
  return (
    TRIGGER_KINDS.includes(workflow.trigger.kind) &&
    allSteps(workflow.steps).every((step) => STEP_TYPES.includes(step.type))
  );
}

// A step with its lists replaced, in the order of `innerLists`; a step without lists stays as it is.
export function withInnerLists(step: WorkflowStep, lists: readonly (readonly WorkflowStep[])[]): WorkflowStep {
  if (step.type !== "branch") {
    return step;
  }
  return {
    ...step,
    branches: step.branches.map((branch, index) => ({ ...branch, steps: [...(lists[index] ?? branch.steps)] })),
    otherwise: [...(lists[step.branches.length] ?? step.otherwise)],
  };
}

// Where a list stands in the record, as the server names fields: `steps`, `steps[2].branches[0].steps` or
// `steps[2].otherwise`.
export function listPath(step: BranchStep, stepPath: string, list: number): string {
  return list < step.branches.length ? `${stepPath}.branches[${list}].steps` : `${stepPath}.otherwise`;
}

// How deep a list stands: the list of the workflow is 0, a list of a step branch there 1, one of a step branch in that 2.
// A step branch stands only in a list above `LIMITS.branchLevels`: its own lists are one deeper.
export function canHoldBranch(level: number): boolean {
  return level < LIMITS.branchLevels;
}

// Whether a step sends a message, with a destination and a text.
export function isSendStep(step: WorkflowStep): step is SendStep {
  return step.type === "send_message" || step.type === "send_buttons";
}

// Why a list does not take a step of this type, null if it does: only a trigger with a message has a message to react
// to, and a list at `level` takes a step branch only above `LIMITS.branchLevels`. "Add step" offers such a step
// disabled, with the reason, and saving or publishing refuses it.
export function stepNotAllowed(
  type: WorkflowStep["type"],
  trigger: WorkflowTrigger["kind"],
  level = 0,
): "needs_message" | "too_deep" | null {
  if (type === "add_reaction" && !hasMessage(trigger)) {
    return "needs_message";
  }
  return type === "branch" && !canHoldBranch(level) ? "too_deep" : null;
}

// How the server spells the key of a step that provides variables (3.25).
const STEP_KEY = /^[a-z][a-z0-9_]*$/;

export function isStepKey(key: string): boolean {
  return key.length <= STEP_KEY_MAX_LENGTH && STEP_KEY.test(key);
}

// The key of a step, if it has one that names its variables.
function keyOf(step: WorkflowStep): string | null {
  switch (step.type) {
    case "send_buttons":
    case "form":
      return step.key !== undefined && isStepKey(step.key) ? step.key : null;
    case "web_request": {
      const key = trimSpace(step.key ?? "");
      return isStepKey(key) ? key : null;
    }
    case "send_message":
    case "delay":
    case "condition":
    case "add_reaction":
    case "add_to_channel":
    case "branch":
      return null;
    default:
      // A type this client does not know names nothing it could use.
      return null;
  }
}

// The key a step has written, whether or not it is spelled right: what keeps another step from having it.
function writtenKey(step: WorkflowStep): string {
  switch (step.type) {
    case "send_message":
    case "delay":
    case "condition":
    case "add_reaction":
    case "add_to_channel":
    case "branch":
      return "";
    case "send_buttons":
    case "form":
      return step.key ?? "";
    case "web_request":
      return trimSpace(step.key ?? "");
    default:
      return "";
  }
}

// What a step that provides variables calls them: `steps.<key>.<name>`. Null for a name that is no such variable.
export function stepVariable(name: string): { key: string; field: string } | null {
  const match = /^steps\.([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)$/.exec(name);
  return match === null ? null : { key: match[1] ?? "", field: match[2] ?? "" };
}

// The key a new step that provides variables proposes: `base` (`choice` for buttons, `form` for a form, `request` for a
// web request), or with the next free number behind it.
export function proposedKey(steps: readonly WorkflowStep[], base = "choice"): string {
  const taken = new Set(allSteps(steps).map(writtenKey));
  if (!taken.has(base)) {
    return base;
  }
  let number = 2;
  while (taken.has(`${base}_${number}`)) {
    number += 1;
  }
  return `${base}_${number}`;
}

// Every step of the tree, a step before the steps it holds.
export function allSteps(steps: readonly WorkflowStep[]): WorkflowStep[] {
  return steps.flatMap((step) => [step, ...innerLists(step).flatMap((list) => allSteps(list))]);
}

// The name of a variable a web request step provides: `steps.<key>.<name>`.
export function outputVariable(key: string, output: string): string {
  return `steps.${key}.${output}`;
}

// What a step provides to the steps that certainly run after it, as `steps.<key>.<name>`: the buttons, the label of the
// chosen one and who chose; a form, each answer by the type of its field and who filled it in; a web request each of
// its outputs, as text.
function providedBy(step: WorkflowStep): readonly Variable[] {
  const key = keyOf(step);
  if (key === null) {
    return [];
  }
  switch (step.type) {
    case "send_buttons":
      return [
        { name: `steps.${key}.button`, type: "text" },
        { name: `steps.${key}.member`, type: "member" },
      ];
    case "form":
      return [
        ...(step.fields ?? [])
          .filter((field) => isFieldKey(field.key))
          .map(
            (field): Variable => ({
              name: `steps.${key}.${field.key}`,
              type: answerType(field.type),
              field: { type: field.type, label: trimSpace(field.label) },
            }),
          ),
        { name: `steps.${key}.${FORM_FILLER}`, type: "member" },
      ];
    case "web_request":
      return (step.outputs ?? [])
        .map(trimSpace)
        .filter((output) => STEP_KEY.test(output))
        .map((output) => ({ name: outputVariable(key, output), type: "text", output: true }));
    case "send_message":
    case "delay":
    case "condition":
    case "add_reaction":
    case "add_to_channel":
    case "branch":
      return [];
    default:
      return [];
  }
}

// The type of the variable an answer gives: a member, a channel, or a text for every other type of field.
function answerType(type: FormFieldType): VariableType {
  return type === "member" || type === "channel" ? type : "text";
}

// A form as the first step of a workflow that starts by hand opens at the start and sends nothing.
export function isStartForm(trigger: WorkflowTrigger, steps: readonly WorkflowStep[], step: WorkflowStep): boolean {
  return step.type === "form" && trigger.kind === "manual" && steps[0]?.id === step.id;
}

// The form a workflow opens at its start, as the channel lists it; null for one without.
export function startFormOf(trigger: WorkflowTrigger, steps: readonly WorkflowStep[]): Form | null {
  const first = steps[0];
  if (first === undefined || first.type !== "form" || trigger.kind !== "manual") {
    return null;
  }
  return { title: first.title ?? "", intro: first.intro ?? "", fields: first.fields ?? [] };
}

// The steps that certainly ran before the step with this ID: the earlier ones of its list, the step that holds the list
// and the earlier ones of that one's list, outward. Null if no step has this ID. What a step inside a branch provides is
// not among them for a step after the branch step: that branch may not have run.
function stepsBefore(steps: readonly WorkflowStep[], id: string): WorkflowStep[] | null {
  for (const [index, step] of steps.entries()) {
    if (step.id === id) {
      return steps.slice(0, index);
    }
    for (const list of innerLists(step)) {
      const inner = stepsBefore(list, id);
      if (inner !== null) {
        return [...steps.slice(0, index + 1), ...inner];
      }
    }
  }
  return null;
}

// The variables a placeholder can name at a step: the trigger's and those of the steps that certainly ran before it.
export function variablesAt(trigger: WorkflowTrigger, steps: readonly WorkflowStep[], stepId: string): Variable[] {
  const all = [...triggerVariables(trigger), ...(stepsBefore(steps, stepId) ?? []).flatMap(providedBy)];
  // A draft may repeat a key: each name once, as its first step or field gives it.
  const seen = new Set<string>();
  return all.filter((variable) => {
    if (seen.has(variable.name)) {
      return false;
    }
    seen.add(variable.name);
    return true;
  });
}

// The variables a step names itself, by the field that names them, after the step's own path: the placeholders of its
// text and of the fields of its call, the variable of its destination, of whom it adds, of who may choose (of buttons
// or a form) and of its comparisons; a step branch those of the comparisons of its branches.
function namedVariables(step: WorkflowStep): { field: string; name: string }[] {
  const named: { field: string; name: string }[] = [];
  const add = (field: string, name: string | undefined) => {
    if (name !== undefined && name !== "") {
      named.push({ field, name });
    }
  };
  const compared = (path: string, comparisons: readonly Comparison[] | undefined) => {
    for (const [index, comparison] of (comparisons ?? []).entries()) {
      add(`${path}.conditions[${index}].variable`, comparison.variable);
    }
  };
  if (isSendStep(step)) {
    for (const name of placeholders(step.text ?? "")) {
      add(".text", name);
    }
    add(".to.variable", step.to?.kind === "variable" ? step.to.variable : undefined);
  }
  switch (step.type) {
    case "form":
      add(".to.variable", step.to?.kind === "variable" ? step.to.variable : undefined);
      for (const [index, name] of (step.choosers?.variables ?? []).entries()) {
        add(`.choosers.variables[${index}]`, name);
      }
      return named;
    case "send_buttons":
      for (const [index, name] of (step.choosers?.variables ?? []).entries()) {
        add(`.choosers.variables[${index}]`, name);
      }
      return named;
    case "add_to_channel":
      add(".member.variable", step.member?.kind === "variable" ? step.member.variable : undefined);
      return named;
    case "condition":
      compared("", step.conditions);
      return named;
    case "branch":
      for (const [index, branch] of step.branches.entries()) {
        compared(`.branches[${index}]`, branch.conditions);
      }
      return named;
    case "web_request":
      for (const [index, field] of (step.data ?? []).entries()) {
        for (const name of placeholders(field.text)) {
          add(`.data[${index}].text`, name);
        }
      }
      return named;
    case "send_message":
    case "delay":
    case "add_reaction":
      return named;
  }
}

// The variables of the workflow a step names that are not available where it stands: its trigger has them or a step of
// the tree provides them, but no step that certainly ran before this one. A step moved away from what it needs is marked
// so at once, before publishing refuses it; a name the workflow does not know at all waits for publishing.
export function misplacedVariables(
  trigger: WorkflowTrigger,
  steps: readonly WorkflowStep[],
  step: WorkflowStep,
): { field: string; name: string }[] {
  const known = new Set(
    [...triggerVariables(trigger), ...allSteps(steps).flatMap(providedBy)].map((variable) => variable.name),
  );
  const available = new Set(variablesAt(trigger, steps, step.id).map((variable) => variable.name));
  return namedVariables(step).filter(({ name }) => known.has(name) && !available.has(name));
}

// Every step of the tree with its path, as the server names fields, and the depth of its list.
export function eachStep(
  steps: readonly WorkflowStep[],
  visit: (step: WorkflowStep, path: string, level: number) => void,
  path = "steps",
  level = 0,
): void {
  for (const [index, step] of steps.entries()) {
    const at = `${path}[${index}]`;
    visit(step, at, level);
    if (step.type === "branch") {
      for (const [list, inner] of innerLists(step).entries()) {
        eachStep(inner, visit, listPath(step, at, list), level + 1);
      }
    }
  }
}

// The fields of the tree that name a variable `misplacedVariables` finds, as problems at the field, also in a draft,
// which saves them.
export function misplacedProblems(trigger: WorkflowTrigger, steps: readonly WorkflowStep[]): FieldProblem[] {
  const problems: FieldProblem[] = [];
  eachStep(steps, (step, path) => {
    for (const { field } of misplacedVariables(trigger, steps, step)) {
      if (problemAt(problems, `${path}${field}`) === null) {
        problems.push({ field: `${path}${field}`, code: "invalid" });
      }
    }
  });
  return problems;
}

// The names of the variables a text asks for, each once, as the server reads them: whatever stands between `{{` and the
// next `}}` on one line, without the space around it. `\{{` writes two braces as text, and braces that never close stay
// text.
export function placeholders(text: string): string[] {
  const names: string[] = [];
  let at = 0;
  while (at < text.length) {
    if (text.startsWith("\\{{", at)) {
      at += 3;
      continue;
    }
    if (text.startsWith("{{", at)) {
      const end = text.indexOf("}}", at + 2);
      const inner = end < 0 ? "" : text.slice(at + 2, end);
      if (end >= 0 && !/[{}\n]/.test(inner)) {
        const name = trimSpace(inner);
        if (!names.includes(name)) {
          names.push(name);
        }
        at = end + 2;
        continue;
      }
    }
    at += 1;
  }
  return names;
}

export function placeholderFor(name: string): string {
  return `{{${name}}}`;
}

// The text with `inserted` in place of the selection, and where the caret goes: behind what was inserted.
export function insertText(
  text: string,
  start: number,
  end: number,
  inserted: string,
): { text: string; caret: number } {
  const from = Math.max(0, Math.min(start, text.length));
  const to = Math.max(from, Math.min(end, text.length));
  return { text: text.slice(0, from) + inserted + text.slice(to), caret: from + inserted.length };
}

// The editor's form: the whole record as `updateWorkflow` saves it, the texts of the steps as the server stores them.
export type WorkflowDraft = {
  name: string;
  emoji: string;
  description: string;
  timeZone: string;
  trigger: WorkflowTrigger;
  steps: readonly WorkflowStep[];
  mentionChannel: boolean;
};

export function workflowDraft(workflow: Workflow): WorkflowDraft {
  return {
    name: workflow.name,
    emoji: workflow.emoji,
    description: workflow.description,
    timeZone: workflow.timeZone,
    trigger: workflow.trigger,
    steps: workflow.steps,
    mentionChannel: workflow.mentionChannel,
  };
}

export function workflowUpdate(draft: WorkflowDraft): Schema<"WorkflowUpdate"> {
  return {
    name: trimSpace(draft.name),
    emoji: trimSpace(draft.emoji),
    description: draft.description,
    timeZone: draft.timeZone,
    trigger: draft.trigger,
    steps: [...draft.steps],
    mentionChannel: draft.mentionChannel,
  };
}

// What is wrong with a field, named by its path as the server names it (`steps[2].text`).
export interface FieldProblem {
  field: string;
  code: FieldErrorCode;
}

// What the server would refuse of a draft without asking the database. Every save checks what a draft must be;
// `complete` adds what publishing checks, and what a published workflow must be on every save: at least one step, each
// with what its type takes, a reaction only under a trigger with a message, and every placeholder and every variable a
// step names available at its step. The steps of every list count toward the limit, and a step branch stands at most
// one list deep (`LIMITS.branchLevels`), also in a draft.
export function draftProblems(draft: WorkflowDraft, complete: boolean): FieldProblem[] {
  const problems: FieldProblem[] = [];
  const add = (field: string, code: FieldErrorCode) => problems.push({ field, code });
  const name = trimSpace(draft.name);
  if (name === "") {
    add("name", "required");
  } else if (lengthOf(name) > LIMITS.workflowNameLength) {
    add("name", "too_long");
  }
  if (iconProblem(trimSpace(draft.emoji)) !== null) {
    add("emoji", "invalid");
  }
  if (lengthOf(storedText(draft.description)) > LIMITS.workflowDescriptionLength) {
    add("description", "too_long");
  }
  if (countedSteps(draft.steps, 0) > LIMITS.stepsPerWorkflow) {
    add("steps", "too_long");
    return problems;
  }
  triggerProblems(draft.trigger, complete, add);
  if (complete && draft.steps.length === 0) {
    add("steps", "required");
  }
  if (webRequests(draft.steps).length > LIMITS.webRequestStepsPerWorkflow) {
    add("steps", "too_long");
  }
  // A key names its variables once in the workflow: the first step that has it, through the whole tree, keeps it.
  const keys = new Set<string>();
  const withMessage = hasMessage(draft.trigger.kind);
  const list = (steps: readonly WorkflowStep[], path: string, level: number) => {
    for (const [index, step] of steps.entries()) {
      const at = `${path}[${index}]`;
      if (step.type === "branch" && !canHoldBranch(level)) {
        add(`${at}.type`, "invalid");
        continue;
      }
      stepProblems(
        step,
        at,
        variablesAt(draft.trigger, draft.steps, step.id),
        withMessage,
        complete,
        isStartForm(draft.trigger, draft.steps, step),
        add,
      );
      const key = writtenKey(step);
      if (key !== "") {
        if (isStepKey(key) && keys.has(key)) {
          add(`${at}.key`, "invalid");
        }
        keys.add(key);
      }
      if (step.type === "branch") {
        for (const [position, branch] of step.branches.slice(0, LIMITS.branchesPerStep).entries()) {
          list(branch.steps, `${at}.branches[${position}].steps`, level + 1);
        }
        list(step.otherwise, `${at}.otherwise`, level + 1);
      }
    }
  };
  list(draft.steps, "steps", 0);
  return problems;
}

// The steps the server counts toward the limit: every step of every list it reads. It reads no list of a step branch
// that stands too deep, nor of a branch beyond `branchesPerStep`.
function countedSteps(steps: readonly WorkflowStep[], level: number): number {
  return steps.reduce((count, step) => {
    if (step.type !== "branch" || !canHoldBranch(level)) {
      return count + 1;
    }
    const lists = [...step.branches.slice(0, LIMITS.branchesPerStep).map((branch) => branch.steps), step.otherwise];
    return count + 1 + lists.reduce((inner, list) => inner + countedSteps(list, level + 1), 0);
  }, 0);
}

// What a trigger takes, by its kind: 1 to `triggerKeywords` keywords of at most `triggerKeywordLength` characters; one
// emoji; up to `triggerVariables` variables, each with its own key. A draft may leave out the keywords and the emoji, and
// a keyword or a key empty.
function triggerProblems(
  trigger: WorkflowTrigger,
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  switch (trigger.kind) {
    case "message_posted": {
      if (trigger.keywords.length > LIMITS.triggerKeywords) {
        add("trigger.keywords", "too_long");
        return;
      }
      if (complete && trigger.keywords.length === 0) {
        add("trigger.keywords", "required");
      }
      for (const [index, keyword] of trigger.keywords.entries()) {
        const value = trimSpace(keyword);
        if (lengthOf(value) > LIMITS.triggerKeywordLength) {
          add(`trigger.keywords[${index}]`, "too_long");
        } else if (complete && value === "") {
          add(`trigger.keywords[${index}]`, "required");
        }
      }
      return;
    }
    case "reaction_added": {
      const emoji = trimSpace(trigger.emoji);
      if (emoji === "") {
        if (complete) {
          add("trigger.emoji", "required");
        }
      } else if (iconProblem(emoji) !== null) {
        add("trigger.emoji", "invalid");
      }
      return;
    }
    case "webhook": {
      if (trigger.variables.length > LIMITS.triggerVariables) {
        add("trigger.variables", "too_long");
        return;
      }
      const seen = new Set<string>();
      for (const [index, variable] of trigger.variables.entries()) {
        const problem = variableKeyProblem(variable.key, seen, complete);
        if (problem !== null) {
          add(`trigger.variables[${index}].key`, problem);
        }
        seen.add(variable.key);
      }
      return;
    }
    case "schedule":
      scheduleProblems(trigger, complete, add);
      return;
    case "manual":
    case "member_joined":
      return;
  }
}

// The key of a variable: lower case letters, digits and underscores, starting with a letter, once in the trigger.
const VARIABLE_KEY = /^[a-z][a-z0-9_]*$/;

function variableKeyProblem(key: string, seen: ReadonlySet<string>, complete: boolean): FieldErrorCode | null {
  if (key === "") {
    return complete ? "required" : null;
  }
  if (lengthOf(key) > LIMITS.triggerVariableKeyLength) {
    return "too_long";
  }
  return VARIABLE_KEY.test(key) && !seen.has(key) ? null : "invalid";
}

const DATE_OF_ONCE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

// Whether a date as `YYYY-MM-DD` is a day of the calendar: not the 30th of February.
export function isDate(value: string): boolean {
  const parts = DATE_OF_ONCE.exec(value);
  if (parts === null) {
    return false;
  }
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  // Not `Date.UTC`, which reads the years 0 to 99 as 1900 to 1999.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// Why the server refuses the date of a "once" (`trigger.date` invalid): a day of the calendar up to today in the
// workflow's time zone has passed, a stored one may be no day at all, and a later one lies beyond what can be planned,
// after the year 9999 in UTC. Without today, as for a zone the browser does not know, it has passed.
export function dateRefusal(date: string, today: string | undefined): "passed" | "not_a_date" | "beyond" {
  if (!isDate(date)) {
    return "not_a_date";
  }
  return today === undefined || date <= today ? "passed" : "beyond";
}

// Who may choose that "Who may choose" offers, given the member variables available at the step: "whoever started the
// run" only where the trigger has somebody, `trigger.member`, or while the step names it still, so that it can be
// changed. Nobody starts the run of a schedule.
export function chooserKindsOffered(
  memberVariables: readonly Variable[],
  current: WorkflowChoosers["kind"],
): WorkflowChoosers["kind"][] {
  return CHOOSER_KINDS.filter(
    (kind) =>
      kind !== "starter" || current === "starter" || memberVariables.some((known) => known.name === "trigger.member"),
  );
}

// The day it is in a time zone, as `YYYY-MM-DD`, the earliest a date of "once" proposes; undefined for a zone the
// browser does not know.
export function todayIn(timeZone: string, now: Date): string | undefined {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((one) => one.type === type)?.value ?? "";
    return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
  } catch {
    return undefined;
  }
}

// What a schedule takes: a time as HH:MM, and the field of its repetition, the date of "once", the weekdays of a weekly
// and the day of a monthly one. A field of another repetition is not allowed. A draft may leave out what it takes. Whether
// the time of "once" has passed only the server says, when publishing.
function scheduleProblems(
  trigger: ScheduleTrigger,
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  const time = trimSpace(trigger.time);
  if (time === "") {
    if (complete) {
      add("trigger.time", "required");
    }
  } else if (!isTimeOfDay(time)) {
    add("trigger.time", "invalid");
  }
  const date = trimSpace(trigger.date ?? "");
  const weekdays = trigger.weekdays ?? [];
  // Another repetition's field is refused if it is there at all, empty too; its own is required, with a value, only for
  // publishing.
  const takes = (field: string, own: boolean, there: boolean, filled: boolean) => {
    if (!own && there) {
      add(`trigger.${field}`, "not_allowed");
    } else if (own && !filled && complete) {
      add(`trigger.${field}`, "required");
    }
    return own && filled;
  };
  if (takes("date", trigger.repeat === "once", trigger.date !== undefined, date !== "") && !isDate(date)) {
    add("trigger.date", "invalid");
  }
  if (
    takes("weekdays", trigger.repeat === "weekly", trigger.weekdays !== undefined, weekdays.length > 0) &&
    weekdays.length > WEEKDAYS.length
  ) {
    add("trigger.weekdays", "too_long");
  }
  const day = trigger.dayOfMonth;
  if (
    takes("dayOfMonth", trigger.repeat === "monthly", day !== undefined, day !== undefined) &&
    day !== undefined &&
    day !== LAST_DAY_OF_MONTH &&
    (day < 1 || day > 31)
  ) {
    add("trigger.dayOfMonth", "invalid");
  }
}

// `start`: a form that opens when a person starts the workflow needs no destination, and whoever starts fills it in.
function stepProblems(
  step: WorkflowStep,
  path: string,
  available: readonly Variable[],
  withMessage: boolean,
  complete: boolean,
  start: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  if (isSendStep(step)) {
    textProblems(step.text, `${path}.text`, available, complete, add);
    destinationProblems(step.to, `${path}.to`, available, withMessage, complete, add);
  }
  switch (step.type) {
    case "send_message":
      return;
    case "delay":
      delayProblems(step.amount, step.unit, path, complete, add);
      return;
    case "condition":
      conditionProblems(step.conditions ?? [], path, available, complete, add);
      return;
    case "branch": {
      if (step.branches.length > LIMITS.branchesPerStep) {
        add(`${path}.branches`, "too_long");
      } else if (complete && step.branches.length < LIMITS.branchesMinPerStep) {
        add(`${path}.branches`, "too_short");
      }
      for (const [index, branch] of step.branches.slice(0, LIMITS.branchesPerStep).entries()) {
        const at = `${path}.branches[${index}]`;
        const name = trimSpace(branch.name);
        if (name === "") {
          if (complete) {
            add(`${at}.name`, "required");
          }
        } else if (lengthOf(name) > LIMITS.branchNameLength) {
          add(`${at}.name`, "too_long");
        }
        // The comparisons of a branch are those of a step that goes on only if, at the place of the step branch.
        conditionProblems(branch.conditions, at, available, complete, add);
      }
      return;
    }
    case "add_reaction": {
      const emoji = trimSpace(step.emoji ?? "");
      if (emoji === "") {
        if (complete) {
          add(`${path}.emoji`, "required");
        }
      } else if (iconProblem(emoji) !== null) {
        add(`${path}.emoji`, "invalid");
      }
      // A reaction goes on the message that started the run: a trigger without one has none.
      if (complete && !withMessage) {
        add(`${path}.type`, "invalid");
      }
      return;
    }
    case "add_to_channel":
      stepMemberProblems(step.member, `${path}.member`, available, complete, add);
      stepChannelProblems(step.channel, `${path}.channel`, complete, add);
      return;
    case "web_request":
      webRequestProblems(step, path, available, complete, add);
      return;
    case "send_buttons":
      keyProblems(step.key, path, complete, add);
      buttonProblems(step.buttons ?? [], `${path}.buttons`, complete, add);
      chooserProblems(step.choosers, step.to, `${path}.choosers`, available, complete, add);
      hoursProblems(step.expiresInHours, path, add);
      return;
    case "form": {
      keyProblems(step.key, path, complete, add);
      const form = { title: step.title ?? "", intro: step.intro ?? "", fields: step.fields ?? [] };
      formProblems(form, path, complete, add);
      const message = complete && !start;
      destinationProblems(step.to, `${path}.to`, available, withMessage, message, add);
      const label = step.buttonLabel ?? "";
      if (trimSpace(label) !== "" && lengthOf(trimSpace(label)) > LIMITS.buttonLabelLength) {
        add(`${path}.buttonLabel`, "too_long");
      }
      chooserProblems(step.choosers, step.to, `${path}.choosers`, available, message, add);
      hoursProblems(step.expiresInHours, path, add);
    }
  }
}

// The key of a step that provides variables: publishing wants one, every save one spelled as the server spells it.
function keyProblems(
  value: string | undefined,
  path: string,
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  const key = value ?? "";
  if (key === "") {
    if (complete) {
      add(`${path}.key`, "required");
    }
  } else if (lengthOf(key) > STEP_KEY_MAX_LENGTH) {
    add(`${path}.key`, "too_long");
  } else if (!isStepKey(key)) {
    add(`${path}.key`, "invalid");
  }
}

// How long buttons or a form stay open: whole hours between the least and the most.
function hoursProblems(
  hours: number | undefined,
  path: string,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  if (
    hours !== undefined &&
    (!Number.isInteger(hours) || hours < LIMITS.buttonsMinHours || hours > LIMITS.buttonsMaxHours)
  ) {
    add(`${path}.expiresInHours`, "invalid");
  }
}

function namesUnknown(text: string, available: readonly Variable[]): boolean {
  return placeholders(text).some((name) => !available.some((known) => known.name === name));
}

// The keys of the data of a call: letters, digits, `_` and `-`, starting with a letter.
const DATA_KEY = /^[A-Za-z][A-Za-z0-9_-]*$/;

// The part of an http or https address that names the host, as far as the client reads it.
const HTTP_AUTHORITY = /^https?:\/\/([^/?#]*)/i;

// Whether an address has the form the server takes: http or https with a host, without credentials or fragment. It
// reads less than the server does, so it never refuses what the server would take; which hosts may be called, only the
// server knows.
export function webRequestUrlProblem(value: string): "invalid" | null {
  const authority = HTTP_AUTHORITY.exec(value)?.[1];
  // A fragment is whatever follows the first `#`; an empty one is none.
  const hash = value.indexOf("#");
  const fragment = hash >= 0 && hash < value.length - 1;
  return authority === undefined || authority === "" || authority.includes("@") || fragment ? "invalid" : null;
}

// A web request: the key in the form of every step key (that it is the only one, `draftProblems` checks), the address,
// the fields of the data and the outputs. Publishing wants the address, each field with its key, every placeholder
// available at the step, and a key where there are outputs.
function webRequestProblems(
  step: WebRequestStep,
  path: string,
  available: readonly Variable[],
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  const key = trimSpace(step.key ?? "");
  if (lengthOf(key) > STEP_KEY_MAX_LENGTH) {
    add(`${path}.key`, "too_long");
  } else if (key !== "" && !STEP_KEY.test(key)) {
    add(`${path}.key`, "invalid");
  }
  const url = trimSpace(step.url ?? "");
  if (url === "") {
    if (complete) {
      add(`${path}.url`, "required");
    }
  } else if (lengthOf(url) > LIMITS.webRequestUrlLength) {
    add(`${path}.url`, "too_long");
  } else if (webRequestUrlProblem(url) !== null) {
    add(`${path}.url`, "invalid");
  }
  const data = step.data ?? [];
  if (data.length > LIMITS.webRequestDataKeys) {
    add(`${path}.data`, "too_long");
  } else {
    const named = new Set<string>();
    for (const [index, field] of data.entries()) {
      const at = `${path}.data[${index}]`;
      const dataKey = trimSpace(field.key);
      if (dataKey === "") {
        if (complete) {
          add(`${at}.key`, "required");
        }
      } else if (lengthOf(dataKey) > LIMITS.webRequestDataKeyLength) {
        add(`${at}.key`, "too_long");
      } else if (!DATA_KEY.test(dataKey) || named.has(dataKey)) {
        add(`${at}.key`, "invalid");
      }
      named.add(dataKey);
      const text = storedText(field.text);
      if (lengthOf(text) > LIMITS.webRequestTextLength) {
        add(`${at}.text`, "too_long");
      } else if (complete && namesUnknown(text, available)) {
        add(`${at}.text`, "invalid");
      }
    }
  }
  const outputs = step.outputs ?? [];
  if (outputs.length > LIMITS.webRequestOutputs) {
    add(`${path}.outputs`, "too_long");
  } else {
    const seen = new Set<string>();
    for (const [index, output] of outputs.entries()) {
      const at = `${path}.outputs[${index}]`;
      const name = trimSpace(output);
      if (name === "") {
        if (complete) {
          add(at, "required");
        }
      } else if (lengthOf(name) > LIMITS.webRequestOutputNameLength) {
        add(at, "too_long");
      } else if (!STEP_KEY.test(name) || seen.has(name)) {
        add(at, "invalid");
      }
      seen.add(name);
    }
  }
  // The outputs are named `steps.<key>.<name>`: without a key, nothing names them.
  if (complete && key === "" && outputs.length > 0) {
    add(`${path}.key`, "required");
  }
}

// The comparisons of a step that goes on only if or of a branch, at `path.conditions`: at most `conditionsPerStep`;
// publishing wants at least one.
function conditionProblems(
  conditions: readonly Comparison[],
  path: string,
  available: readonly Variable[],
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  if (conditions.length > LIMITS.conditionsPerStep) {
    add(`${path}.conditions`, "too_long");
  } else if (complete && conditions.length === 0) {
    add(`${path}.conditions`, "required");
  }
  for (const [index, comparison] of conditions.slice(0, LIMITS.conditionsPerStep).entries()) {
    comparisonProblems(comparison, `${path}.conditions[${index}]`, available, complete, add);
  }
}

// How long a step waits: a whole amount of minutes, hours or days, at least a minute and at most `delayMaxDays` days. A
// draft may leave both out.
function delayProblems(
  amount: number | undefined,
  unit: DelayUnit | undefined,
  path: string,
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  const known = unit !== undefined && DELAY_UNITS.includes(unit);
  if (unit === undefined) {
    if (complete) {
      add(`${path}.unit`, "required");
    }
  } else if (!known) {
    add(`${path}.unit`, "invalid");
  }
  if (amount === undefined) {
    if (complete) {
      add(`${path}.amount`, "required");
    }
  } else if (!Number.isInteger(amount) || amount < 1 || amount > delayMaxAmount(known ? unit : "minutes")) {
    add(`${path}.amount`, "invalid");
  }
}

// The most of a unit a step waits: 30 days in minutes, hours or days.
export function delayMaxAmount(unit: DelayUnit): number {
  return Math.floor((LIMITS.delayMaxDays * 24 * 60) / DELAY_UNIT_MINUTES[unit]);
}

// Whom a step means: a member it names or a variable of the type member available at the step.
function stepMemberProblems(
  member: WorkflowStepMember | undefined,
  path: string,
  available: readonly Variable[],
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  if (member === undefined) {
    if (complete) {
      add(path, "required");
    }
    return;
  }
  if (member.kind !== "member" && member.kind !== "variable") {
    add(`${path}.kind`, "invalid");
    return;
  }
  if (member.kind !== "member" && member.memberId !== undefined) {
    add(`${path}.memberId`, "not_allowed");
  } else if (member.kind === "member" && complete && member.memberId === undefined) {
    add(`${path}.memberId`, "required");
  }
  const variable = member.variable ?? "";
  if (member.kind !== "variable" && variable !== "") {
    add(`${path}.variable`, "not_allowed");
  } else if (member.kind === "variable" && complete) {
    if (variable === "") {
      add(`${path}.variable`, "required");
    } else if (!available.some((known) => known.name === variable && known.type === "member")) {
      add(`${path}.variable`, "invalid");
    }
  }
}

// Which channel a step means: the channel of the run, or one it names.
function stepChannelProblems(
  channel: WorkflowStepChannel | undefined,
  path: string,
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  if (channel === undefined) {
    if (complete) {
      add(path, "required");
    }
    return;
  }
  if (channel.kind !== "run_channel" && channel.kind !== "channel") {
    add(`${path}.kind`, "invalid");
    return;
  }
  if (channel.kind === "run_channel" && channel.conversationId !== undefined) {
    add(`${path}.conversationId`, "not_allowed");
  } else if (channel.kind === "channel" && complete && channel.conversationId === undefined) {
    add(`${path}.conversationId`, "required");
  }
}

function textProblems(
  value: string | undefined,
  path: string,
  available: readonly Variable[],
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  const text = storedText(value ?? "");
  if (lengthOf(text) > LIMITS.messageLength) {
    add(path, "too_long");
  } else if (complete && text === "") {
    add(path, "required");
  } else if (complete && namesUnknown(text, available)) {
    add(path, "invalid");
  }
}

// The buttons of a step: at most `buttonsPerMessage`, each label once and at most `buttonLabelLength` characters on one
// line. Publishing wants at least one, each with its label.
function buttonProblems(
  buttons: readonly WorkflowButton[],
  path: string,
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  if (buttons.length > LIMITS.buttonsPerMessage) {
    add(path, "too_long");
    return;
  }
  if (complete && buttons.length === 0) {
    add(path, "required");
  }
  const labels = new Set<string>();
  for (const [index, button] of buttons.entries()) {
    const label = trimSpace(button.label);
    if (lengthOf(label) > LIMITS.buttonLabelLength) {
      add(`${path}[${index}].label`, "too_long");
    } else if (label === "") {
      if (complete) {
        add(`${path}[${index}].label`, "required");
      }
    } else if (labels.has(label)) {
      add(`${path}[${index}].label`, "invalid");
    }
    labels.add(label);
    if (button.style !== undefined && !BUTTON_STYLES.includes(button.style)) {
      add(`${path}[${index}].style`, "invalid");
    }
  }
}

// Whether a step sends a direct message, where its one person chooses; a variable may hold a member or a channel.
export function sendsDirect(to: WorkflowDestination | undefined, available: readonly Variable[]): boolean {
  if (to?.kind === "variable") {
    return available.some((known) => known.name === to.variable && known.type === "member");
  }
  return to?.kind === "member";
}

// Who may choose: each kind takes only its own fields, and a direct message only `everyone`. Publishing wants a member
// or a variable for `members`, every variable one of a member that is available at the step, and `trigger.member` for
// `starter`.
function chooserProblems(
  choosers: WorkflowChoosers | undefined,
  to: WorkflowDestination | undefined,
  path: string,
  available: readonly Variable[],
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  if (choosers === undefined) {
    return;
  }
  if (!CHOOSER_KINDS.includes(choosers.kind)) {
    add(`${path}.kind`, "invalid");
    return;
  }
  if (sendsDirect(to, available) && choosers.kind !== "everyone") {
    add(`${path}.kind`, "not_allowed");
  }
  const memberIds = choosers.memberIds ?? [];
  const variables = choosers.variables ?? [];
  if (choosers.kind !== "members") {
    if (memberIds.length > 0) {
      add(`${path}.memberIds`, "not_allowed");
    }
    if (variables.length > 0) {
      add(`${path}.variables`, "not_allowed");
    }
    if (
      complete &&
      choosers.kind === "starter" &&
      !available.some((known) => known.name === "trigger.member" && known.type === "member")
    ) {
      add(`${path}.kind`, "invalid");
    }
    return;
  }
  if (memberIds.length + variables.length > LIMITS.choosersPerMessage) {
    add(`${path}.memberIds`, "too_long");
    return;
  }
  if (complete && memberIds.length + variables.length === 0) {
    add(`${path}.memberIds`, "required");
  }
  if (!complete) {
    return;
  }
  for (const [index, name] of variables.entries()) {
    if (!available.some((known) => known.name === name && known.type === "member")) {
      add(`${path}.variables[${index}]`, "invalid");
    }
  }
}

function destinationProblems(
  to: WorkflowDestination | undefined,
  path: string,
  available: readonly Variable[],
  withMessage: boolean,
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  if (!complete) {
    return;
  }
  if (to === undefined) {
    add(path, "required");
    return;
  }
  switch (to.kind) {
    case "run_channel":
      return;
    case "thread":
      // A reply goes into the thread of the message that started the run: a trigger without one has none.
      if (!withMessage) {
        add(`${path}.kind`, "invalid");
      }
      return;
    case "channel":
      if (to.conversationId === undefined) {
        add(`${path}.conversationId`, "required");
      }
      return;
    case "member":
      if (to.memberId === undefined) {
        add(`${path}.memberId`, "required");
      }
      return;
    case "variable":
      if (to.variable === undefined || to.variable === "") {
        add(`${path}.variable`, "required");
      } else if (
        !available.some((known) => known.name === to.variable && (known.type === "member" || known.type === "channel"))
      ) {
        // Only a variable that holds a member (a direct message) or a channel names where a message goes.
        add(`${path}.variable`, "invalid");
      }
  }
}

// A step's text as its field shows it: `@channel` and `@here` by name. Other IDs stay as they are, since the field knows
// no names for them, and go out again like that.
export function stepTextField(stored: string, codeOf: CodeOf): string {
  return decodeMentions(stored, [], () => null, codeOf).text;
}

// A step's text as the server stores it: `@channel` and `@here` become what they stand for where the workflow may
// address everybody, as in the composer of somebody who may (3.25); otherwise they stay text.
export function storedStepText(field: string, mentionChannel: boolean, codeOf: CodeOf): string {
  return encodeMentions(field, [], mentionChannel, codeOf);
}

// "May address everybody" switched on or off: the texts of the steps follow, so that what a step says matches what the
// workflow may do.
export function withMentionChannel(draft: WorkflowDraft, mentionChannel: boolean, codeOf: CodeOf): WorkflowDraft {
  const recode = (step: WorkflowStep): WorkflowStep => {
    const own =
      !isSendStep(step) || step.text === undefined
        ? step
        : { ...step, text: storedStepText(stepTextField(step.text, codeOf), mentionChannel, codeOf) };
    const lists = innerLists(own);
    return lists.length === 0
      ? own
      : withInnerLists(
          own,
          lists.map((list) => list.map(recode)),
        );
  };
  return { ...draft, mentionChannel, steps: draft.steps.map(recode) };
}

// The problem with this one field; the first, if there are several.
export function problemAt(problems: readonly FieldProblem[], field: string): FieldErrorCode | null {
  return problems.find((problem) => problem.field === field)?.code ?? null;
}

// Whether what a form keeps for its message has a problem: at the start it sends none, but the server still checks it.
export function messageSettingsProblem(problems: readonly FieldProblem[], path: string): boolean {
  return (
    problemAt(problems, `${path}.buttonLabel`) !== null ||
    problemAt(problems, `${path}.expiresInHours`) !== null ||
    problemUnder(problems, `${path}.to`) !== null ||
    problemUnder(problems, `${path}.choosers`) !== null
  );
}

// Whether something within this part of the record has a problem: the step `steps[2]` for `steps[2].to.memberId`.
// The code of the first problem at a field or inside it (`path.x`, `path[0]`), null if there is none.
export function problemUnder(problems: readonly FieldProblem[], path: string): FieldErrorCode | null {
  return (
    problems.find(
      (problem) =>
        problem.field === path || problem.field.startsWith(`${path}.`) || problem.field.startsWith(`${path}[`),
    )?.code ?? null
  );
}

export function hasProblemUnder(problems: readonly FieldProblem[], path: string): boolean {
  return problemUnder(problems, path) !== null;
}

// The problems of the person's input first, then those the server named for fields the input does not name itself.
export function mergeProblems(local: readonly FieldProblem[], server: readonly FieldProblem[]): FieldProblem[] {
  return [...local, ...server.filter((problem) => problemAt(local, problem.field) === null)];
}

// A new step of this type, with the ID the client chooses for it. A message goes to the run's channel until the person
// chooses another destination. A step with buttons proposes a key that no other step of `steps` has, starts with one
// button to name and lets everybody in the conversation choose, for as long as the server would unless set. A form
// starts with one field of text to name; its button keeps the server's label until the person sets one. A wait
// starts at a day, a condition with one comparison of the first variable that is compared with something, and a step
// that adds somebody with whoever started the run, into a channel still to choose. A web request proposes a key as
// well, which the person can change. Nobody starts the run of a schedule: there the step that adds somebody starts
// with a member still to choose. A step branch starts with the two branches it needs at least, named by `branchName`
// and each with a comparison as a condition starts, and an empty otherwise. `available` are the variables at the step.
export function newStep(
  type: WorkflowStep["type"],
  id: string,
  steps: readonly WorkflowStep[] = [],
  available: readonly Variable[] = [],
  branchName: (values: { position: number }) => string = ({ position }) => String(position),
): WorkflowStep {
  switch (type) {
    case "branch":
      return {
        id,
        type,
        branches: Array.from({ length: LIMITS.branchesMinPerStep }, (_, index) =>
          newBranch(branchName({ position: index + 1 }), available),
        ),
        otherwise: [],
      };
    case "send_message":
      return { id, type, to: { kind: "run_channel" }, text: "" };
    case "form":
      return {
        id,
        type,
        key: proposedKey(steps, "form"),
        title: "",
        intro: "",
        fields: [{ key: "answer", label: "", hint: "", type: "text", required: false }],
        to: { kind: "run_channel" },
        choosers: { kind: "everyone" },
        expiresInHours: LIMITS.buttonsDefaultHours,
      };
    case "delay":
      return { id, type, amount: 1, unit: "days" };
    case "condition":
      return { id, type, conditions: [newComparison(available)] };
    case "add_reaction":
      return { id, type, emoji: "" };
    case "add_to_channel": {
      const starter = available.some((known) => known.name === "trigger.member" && known.type === "member");
      return {
        id,
        type,
        member: starter ? { kind: "variable", variable: "trigger.member" } : { kind: "member" },
        channel: { kind: "channel" },
      };
    }
    case "send_buttons":
      return {
        id,
        type,
        key: proposedKey(steps),
        to: { kind: "run_channel" },
        text: "",
        buttons: [{ label: "", style: "plain" }],
        choosers: { kind: "everyone" },
        expiresInHours: LIMITS.buttonsDefaultHours,
      };
    case "web_request":
      return { id, type, key: proposedKey(steps, "request"), url: "", data: [], outputs: [] };
  }
}

// The web request steps of a workflow, through the whole tree.
export function webRequests(steps: readonly WorkflowStep[]): WebRequestStep[] {
  return allSteps(steps).filter((step): step is WebRequestStep => step.type === "web_request");
}

// The kinds of step "Add step" offers: a web request only where the installation makes calls outside and while the
// workflow has fewer than it may.
export function offeredStepTypes(
  types: readonly WorkflowStep["type"][],
  steps: readonly WorkflowStep[],
  outboundIntegrations: boolean,
): { type: WorkflowStep["type"]; full: boolean }[] {
  return types
    .filter((type) => type !== "web_request" || outboundIntegrations)
    .map((type) => ({
      type,
      full: type === "web_request" && webRequests(steps).length >= LIMITS.webRequestStepsPerWorkflow,
    }));
}

// The host of an address in lower case, null if it has none.
function hostOf(value: string): string | null {
  try {
    // The browser gives a name outside ASCII in its ASCII form, as the server names it; neither the brackets of an
    // IPv6 address nor a final dot are part of the host it names.
    const host = new URL(trimSpace(value)).hostname
      .toLowerCase()
      .replace(/^\[(.*)\]$/, "$1")
      .replace(/\.$/, "");
    return host === "" ? null : host;
  } catch {
    return null;
  }
}

// The hosts the web request steps call, each once and in the order of the steps, as the server names them
// (`ChannelWorkflow.hosts`).
export function hostsCalled(steps: readonly WorkflowStep[]): string[] {
  const hosts: string[] = [];
  for (const step of webRequests(steps)) {
    const host = hostOf(step.url ?? "");
    if (host !== null && !hosts.includes(host)) {
      hosts.push(host);
    }
  }
  return hosts;
}

// The variable that holds the text of a message, with a trigger that a message sets off.
export const MESSAGE_TEXT_VARIABLE = "trigger.message.text";

// Whether a web request step sends the text of a message out (`ChannelWorkflow.sendsMessageText`).
export function sendsMessageText(steps: readonly WorkflowStep[]): boolean {
  return webRequests(steps).some((step) =>
    (step.data ?? []).some((field) => placeholders(field.text).includes(MESSAGE_TEXT_VARIABLE)),
  );
}

// A new branch: its name, one comparison as a condition starts with, and no steps yet.
export function newBranch(name: string, available: readonly Variable[]): WorkflowBranch {
  return { name, conditions: [newComparison(available)], steps: [] };
}

// The name "Add branch" proposes: the next number behind the branches there are, with the next free one where a branch
// is called like that already.
export function proposedBranchName(
  branches: readonly WorkflowBranch[],
  name: (values: { position: number }) => string,
): string {
  const taken = new Set(branches.map((branch) => trimSpace(branch.name)));
  let position = branches.length + 1;
  while (taken.has(name({ position }))) {
    position += 1;
  }
  return name({ position });
}

// A list of the tree: that of the workflow (`holder` null) or one of the step branch with the ID `holder`, by its place
// in `innerLists`: a branch by its position, otherwise behind the branches.
export interface ListPlace {
  holder: string | null;
  list: number;
}

// Where a step stands: its list, its position there and how deep that list is.
export interface StepPlace extends ListPlace {
  index: number;
  level: number;
}

export function placeOf(
  steps: readonly WorkflowStep[],
  id: string,
  place: ListPlace = { holder: null, list: 0 },
  level = 0,
): StepPlace | null {
  for (const [index, step] of steps.entries()) {
    if (step.id === id) {
      return { ...place, index, level };
    }
    for (const [list, inner] of innerLists(step).entries()) {
      const found = placeOf(inner, id, { holder: step.id, list }, level + 1);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}

// The tree with the list at `place` changed by `edit`; as it was if there is no such list.
export function editList(
  steps: readonly WorkflowStep[],
  place: ListPlace,
  edit: (list: readonly WorkflowStep[]) => WorkflowStep[],
): WorkflowStep[] {
  if (place.holder === null) {
    return edit(steps);
  }
  return steps.map((step) => {
    const lists = innerLists(step);
    if (lists.length === 0) {
      return step;
    }
    if (step.id === place.holder) {
      return withInnerLists(
        step,
        lists.map((list, index) => (index === place.list ? edit(list) : list)),
      );
    }
    return withInnerLists(
      step,
      lists.map((list) => editList(list, place, edit)),
    );
  });
}

// How many lists of step branches a step holds inside each other: 0 for a step without lists, 1 for a step branch
// without a step branch inside, 2 with one.
function depthOf(step: WorkflowStep): number {
  const lists = innerLists(step);
  return lists.length === 0 ? 0 : 1 + Math.max(0, ...lists.flatMap((list) => list.map(depthOf)));
}

// A list "Move to …" offers a step: a branch or otherwise of a step branch next to it in its list, another list of the
// step branch that holds its list, or the list around that step branch. `step` is the position, from 1, of the step
// branch whose lists these are in the list of the step moved; null for the step branch that holds its list, and for the
// list around, which takes it right behind that step branch.
export type MoveTarget = { to: ListPlace; index: number } & (
  | { kind: "branch"; branch: number; name: string; step: number | null }
  | { kind: "otherwise"; step: number | null }
  | { kind: "around"; step: number }
);

// Where "Move to …" can take a step: into the lists next to its own, as `MoveTarget` says, where a step branch still
// stands at most one list deep. A step that goes into a list goes behind its steps.
export function moveTargets(steps: readonly WorkflowStep[], id: string): MoveTarget[] {
  const place = placeOf(steps, id);
  const moved = place === null ? undefined : listOf(steps, place)?.[place.index];
  if (place === null || moved === undefined) {
    return [];
  }
  const fits = (level: number) => level + depthOf(moved) <= LIMITS.branchLevels;
  const targets: MoveTarget[] = [];
  const into = (holder: WorkflowStep, step: number | null, skip: number | null) => {
    if (holder.type !== "branch") {
      return;
    }
    for (const [list, inner] of innerLists(holder).entries()) {
      if (list === skip) {
        continue;
      }
      const to = { holder: holder.id, list };
      const branch = holder.branches[list];
      targets.push(
        branch === undefined
          ? { kind: "otherwise", step, to, index: inner.length }
          : { kind: "branch", branch: list, name: trimSpace(branch.name), step, to, index: inner.length },
      );
    }
  };
  const own = listOf(steps, place) ?? [];
  if (fits(place.level + 1)) {
    for (const [index, sibling] of own.entries()) {
      if (sibling.id !== id) {
        into(sibling, index + 1, null);
      }
    }
  }
  if (place.holder !== null) {
    const holder = placeOf(steps, place.holder);
    const around = holder === null ? undefined : listOf(steps, holder);
    const step = around?.[holder?.index ?? -1];
    if (holder !== null && step !== undefined) {
      into(step, null, place.list);
      targets.push({ kind: "around", step: holder.index + 1, to: holder, index: holder.index + 1 });
    }
  }
  return targets;
}

// The list a place names in the tree, undefined if there is none.
function listOf(steps: readonly WorkflowStep[], place: ListPlace): readonly WorkflowStep[] | undefined {
  if (place.holder === null) {
    return steps;
  }
  const holder = allSteps(steps).find((step) => step.id === place.holder);
  return holder === undefined ? undefined : innerLists(holder)[place.list];
}

// The tree with the step taken out of its list and put into another at a position of that list as it is without the
// step; as it was if there is no such step.
export function moveStep(steps: readonly WorkflowStep[], id: string, to: ListPlace, index: number): WorkflowStep[] {
  const place = placeOf(steps, id);
  const moved = place === null ? undefined : listOf(steps, place)?.[place.index];
  if (place === null || moved === undefined) {
    return [...steps];
  }
  const without = editList(steps, place, (list) => list.filter((step) => step.id !== id));
  return editList(without, { holder: to.holder, list: to.list }, (list) => [
    ...list.slice(0, index),
    moved,
    ...list.slice(index),
  ]);
}

// Another destination for a step with buttons or a form: a direct message goes to one person, who chooses, so who may
// choose goes back to everybody there.
export function withDestination(
  step: MessageStep,
  to: WorkflowDestination,
  available: readonly Variable[],
): MessageStep {
  if (
    step.type !== "send_message" &&
    sendsDirect(to, available) &&
    step.choosers !== undefined &&
    step.choosers.kind !== "everyone"
  ) {
    return { ...step, to, choosers: { kind: "everyone" } };
  }
  return { ...step, to };
}

// Another kind of who may choose keeps nothing of the one before: each kind takes only its own fields.
export function choosersOf(kind: WorkflowChoosers["kind"], current: WorkflowChoosers | undefined): WorkflowChoosers {
  if (current?.kind === kind) {
    return current;
  }
  return kind === "members" ? { kind, memberIds: [], variables: [] } : { kind };
}

// Another destination keeps nothing of the one before: each kind takes only its own field.
export function destinationOf(
  kind: WorkflowDestination["kind"],
  current: WorkflowDestination | undefined,
): WorkflowDestination {
  if (current?.kind === kind) {
    return current;
  }
  const next: WorkflowDestination = { kind };
  // Whoever starts the run is the one member a variable holds with the trigger `manual`.
  return kind === "variable" ? { ...next, variable: "trigger.member" } : next;
}

export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const moved = items[from];
  if (moved === undefined || to < 0 || to >= items.length || from === to) {
    return [...items];
  }
  const rest = items.filter((_, index) => index !== from);
  return [...rest.slice(0, to), moved, ...rest.slice(to)];
}

// What the list of a channel says about what starts a workflow there, with its keywords or its emoji; the language
// catalogs hold the words.
export interface TriggerDetailTexts {
  message_posted: (values: { keywords: string }) => string;
  reaction_added: (values: { emoji: string }) => string;
  member_joined: string;
  webhook: string;
  schedule: string;
}

// What starts a workflow, in a sentence for everybody in a channel it is switched on in. Null for the start by hand,
// which the list says otherwise, and for a kind this client does not know.
export function triggerDetail(trigger: WorkflowTrigger, texts: TriggerDetailTexts): string | null {
  switch (trigger.kind) {
    case "message_posted":
      return texts.message_posted({
        keywords: trigger.keywords
          .map(trimSpace)
          .filter((keyword) => keyword !== "")
          .join(", "),
      });
    case "reaction_added":
      return texts.reaction_added({ emoji: trigger.emoji });
    case "member_joined":
      return texts.member_joined;
    case "webhook":
      return texts.webhook;
    case "schedule":
      return texts.schedule;
    case "manual":
      return null;
  }
  return null;
}

// The words a summary of a step that sends is built from, by where it sends; the language catalogs hold them.
export interface DestinationWords {
  runChannel: string;
  thread: string;
  channel: (values: { name: string }) => string;
  someChannel: string;
  member: (values: { name: string }) => string;
  someMember: string;
  variable: (values: { label: string }) => string;
  // A variable that holds a channel, by its label.
  channelVariable: (values: { label: string }) => string;
  nowhere: string;
}

// How the variables of a step with a key are called: by the key of the step, an output of a web request also by its
// name, an answer of a form also by the label of its field.
export interface StepVariableLabels {
  button: (values: { key: string }) => string;
  member: (values: { key: string }) => string;
  output: (values: { key: string; name: string }) => string;
  answer: (values: { key: string; label: string }) => string;
  filler: (values: { key: string }) => string;
}

// The words of the summaries of the steps that do not send a message; the language catalogs hold them.
export interface OtherStepWords {
  delay: Readonly<Record<DelayUnit, (values: { amount: number }) => string>>;
  delayUnset: string;
  condition: (values: { count: number }) => string;
  branch: (values: { count: number }) => string;
  reaction: (values: { emoji: string }) => string;
  reactionUnset: string;
  add: (values: { member: string; channel: string }) => string;
  someMember: string;
  runChannel: string;
  channel: (values: { name: string }) => string;
  someChannel: string;
}

// What the editor and the list say about the times of a schedule: when it runs next, in the reader's own time zone;
// when a published "once" ran; that a draft runs once it is published; that the schedule of a published workflow that
// runs stopped, because its job gave up, and publishing it again plans it anew. Null for every other trigger, and where
// a schedule has no next time for a reason the state of the workflow tells. The trigger may be the editor's, not yet
// saved; the times are those of the saved workflow.
export type ScheduleNote =
  | { kind: "next"; at: string }
  | { kind: "ran"; at: string }
  | { kind: "draft" }
  | { kind: "stopped" };

export function scheduleNote(
  workflow: Pick<Workflow, "trigger" | "state" | "nextRunAt" | "lastScheduledAt"> &
    Partial<Pick<Workflow, "inactiveReason">>,
): ScheduleNote | null {
  const { trigger } = workflow;
  if (trigger.kind !== "schedule") {
    return null;
  }
  // A pod of the previous release sends neither field: they are absent then, not null.
  const next = workflow.nextRunAt ?? null;
  const last = workflow.lastScheduledAt ?? null;
  if (next !== null) {
    return { kind: "next", at: next };
  }
  if (workflow.state === "draft") {
    return { kind: "draft" };
  }
  if (workflow.state !== "published") {
    return null;
  }
  if (trigger.repeat === "once" && last !== null) {
    return { kind: "ran", at: last };
  }
  // Null, not absent: a pod of this release says there is no next time although the workflow runs.
  return workflow.nextRunAt === null && workflow.inactiveReason == null ? { kind: "stopped" } : null;
}

// When a view of workflows loads again for the next runs it shows (`nextRunAt`): the job of a schedule moves it on
// without an event. Shortly after the earliest of them, so that the job has run, and every half minute while that
// time has passed, for a job that runs late; false without one. At most a day ahead, which a timer can wait.
export function scheduleRefresh(times: readonly (string | null | undefined)[], now: number): number | false {
  const due = times.flatMap((time) => (time == null ? [] : [Date.parse(time)])).filter(Number.isFinite);
  if (due.length === 0) {
    return false;
  }
  const wait = Math.min(...due) + SCHEDULE_REFRESH_AFTER_MS - now;
  return wait > 0 ? Math.min(wait, SCHEDULE_REFRESH_MAX_MS) : SCHEDULE_LATE_REFRESH_MS;
}

// The words a summary is built from; the language catalogs hold them.
export interface SummaryTexts {
  webRequest: {
    to: (values: { host: string }) => string;
    nowhere: string;
  };
  sendMessage: DestinationWords;
  sendButtons: DestinationWords;
  form: DestinationWords;
  // A form that opens when a person starts the workflow, by its title.
  formStart: (values: { title: string }) => string;
  formStartUntitled: string;
  other: OtherStepWords;
  unknownStep: UnknownStepWords;
  variables: Readonly<Record<string, string>>;
  stepVariables: StepVariableLabels;
}

// The words for a step of a type this client does not know, by that type if it has one.
export interface UnknownStepWords {
  plain: string;
  typed: (values: { type: string }) => string;
}

export function unknownStepText(words: UnknownStepWords, type: string): string {
  return type === "" ? words.plain : words.typed({ type });
}

// The names the summary shows for IDs; null while unknown or not visible to the person.
export interface SummaryNames {
  channel: (conversationId: string) => string | null;
  member: (memberId: string) => string | null;
}

// The text for a value the API carries as a string that a later version may extend: null for one the catalog lacks.
export function labelFor(labels: Readonly<Record<string, string>>, key: string): string | null {
  return Object.hasOwn(labels, key) ? (labels[key] ?? null) : null;
}

// A variable by what it means, where the catalog knows it; a step's by the step's key, an output of a web request
// (`output`) also by its name, an answer of a form in `root` by the label of its field; otherwise by its name.
export function variableLabel(
  name: string,
  labels: Readonly<Record<string, string>>,
  steps?: StepVariableLabels,
  output = false,
  root: readonly WorkflowStep[] = [],
): string {
  const known = labelFor(labels, name);
  if (known !== null) {
    return known;
  }
  const own = stepVariable(name);
  if (own === null || steps === undefined) {
    return name;
  }
  if (output) {
    return steps.output({ key: own.key, name: own.field });
  }
  const source = allSteps(root).find((step) => writtenKey(step) === own.key);
  if (source?.type === "form") {
    if (own.field === FORM_FILLER) {
      return steps.filler({ key: own.key });
    }
    const field = (source.fields ?? []).find((entry) => entry.key === own.field);
    return steps.answer({
      key: own.key,
      label: field === undefined || trimSpace(field.label) === "" ? own.field : trimSpace(field.label),
    });
  }
  if (own.field === "button") {
    return steps.button({ key: own.key });
  }
  if (own.field === "member") {
    return steps.member({ key: own.key });
  }
  return name;
}

// A step in one line, as its card shows it closed: "Send a message to #general", "Wait 1 day", "React with 👀". `root`
// gives the labels of variables and whether a form opens at the start.
export function stepSummary(
  step: WorkflowStep,
  texts: SummaryTexts,
  names: SummaryNames,
  trigger?: WorkflowTrigger,
  root: readonly WorkflowStep[] = [],
): string {
  const other = texts.other;
  switch (step.type) {
    case "send_message":
    case "send_buttons":
      return sendSummary(step, texts, names, trigger, root);
    case "form": {
      if (trigger !== undefined && isStartForm(trigger, root, step)) {
        const title = trimSpace(step.title ?? "");
        return title === "" ? texts.formStartUntitled : texts.formStart({ title });
      }
      return sendSummary(step, texts, names, trigger, root);
    }
    case "delay":
      // A newer version may have saved a unit this one does not know.
      return step.amount === undefined || step.unit === undefined || !Object.hasOwn(other.delay, step.unit)
        ? other.delayUnset
        : other.delay[step.unit]({ amount: step.amount });
    case "condition":
      return other.condition({ count: step.conditions?.length ?? 0 });
    case "branch":
      return other.branch({ count: step.branches.length });
    case "add_reaction": {
      const emoji = trimSpace(step.emoji ?? "");
      return emoji === "" ? other.reactionUnset : other.reaction({ emoji });
    }
    case "web_request": {
      const host = hostOf(step.url ?? "");
      return host === null ? texts.webRequest.nowhere : texts.webRequest.to({ host });
    }
    case "add_to_channel":
      return other.add({
        member: memberSummary(step.member, texts, names, root),
        channel: channelSummary(step.channel, other, names),
      });
    default:
      // The history of a workflow a newer version saved.
      return unknownStepText(texts.unknownStep, (step as { type: string }).type);
  }
}

// The words of the line under the name of a branch, which says what it compares; the language catalogs hold them.
export interface ComparisonWords {
  operators: Readonly<Record<Comparison["operator"], string>>;
  // A comparison and its parts: the variable, the comparison and what it compares with, if anything.
  comparison: {
    plain: (values: { variable: string; operator: string }) => string;
    value: (values: { variable: string; operator: string; value: string }) => string;
  };
  text: (values: { value: string }) => string;
  channel: (values: { name: string }) => string;
  someChannel: string;
  someMember: string;
  someVariable: string;
  // All comparisons of a branch, which must all hold, as a list in the person's language.
  all: (values: { comparisons: string }) => string;
  list: (items: readonly string[]) => string;
  none: string;
}

// What the comparisons of a branch say, in one line: "If Button of choice equals “Approve”". The variables available at
// the step decide whether a comparison names a member or a channel, also before one is chosen.
export function comparisonsSummary(
  comparisons: readonly Comparison[],
  available: readonly Variable[],
  words: ComparisonWords,
  texts: Pick<SummaryTexts, "variables" | "stepVariables">,
  names: SummaryNames,
): string {
  if (comparisons.length === 0) {
    return words.none;
  }
  const parts = comparisons.map((comparison) => {
    const variable =
      comparison.variable === ""
        ? words.someVariable
        : variableLabel(comparison.variable, texts.variables, texts.stepVariables);
    const operator = words.operators[comparison.operator] ?? comparison.operator;
    // A variable no longer available at the step: the ID the comparison holds says what it was.
    const type = typeOf(comparison.variable, available) ?? (comparison.conversationId === undefined ? null : "channel");
    switch (comparedWith(comparison.operator, type)) {
      case "nothing":
        return words.comparison.plain({ variable, operator });
      case "member": {
        const name = comparison.memberId === undefined ? null : names.member(comparison.memberId);
        return words.comparison.value({ variable, operator, value: name ?? words.someMember });
      }
      case "channel": {
        const name = comparison.conversationId === undefined ? null : names.channel(comparison.conversationId);
        return words.comparison.value({
          variable,
          operator,
          value: name === null ? words.someChannel : words.channel({ name }),
        });
      }
    }
    return words.comparison.value({
      variable,
      operator,
      value: words.text({ value: trimSpace(comparison.value ?? "") }),
    });
  });
  return words.all({ comparisons: words.list(parts) });
}

// The list of a step branch a step stands in: a branch by its position from 1, or otherwise, with the ID of the step
// branch and where that one stands in turn (null at the top).
export type StepWithin =
  | { kind: "branch"; holder: string; name: string; position: number; around: StepWithin | null }
  | { kind: "otherwise"; holder: string; around: StepWithin | null };

// Where a step stands in a workflow, for the history: its position in its list from 1 and, for a step in a list of a
// step branch, which list that is. Null for a step the workflow no longer has.
export interface StepLocation {
  step: WorkflowStep;
  position: number;
  within: StepWithin | null;
}

export function locateStep(steps: readonly WorkflowStep[], id: string): StepLocation | null {
  const place = placeOf(steps, id);
  const step = place === null ? undefined : listOf(steps, place)?.[place.index];
  if (place === null || step === undefined) {
    return null;
  }
  if (place.holder === null) {
    return { step, position: place.index + 1, within: null };
  }
  const holder = place.holder;
  const found = allSteps(steps).find((candidate) => candidate.id === holder);
  const branch = found?.type === "branch" ? found.branches[place.list] : undefined;
  // The step branch stands at most one list in, so this goes at most one more level.
  const around = locateStep(steps, holder)?.within ?? null;
  return {
    step,
    position: place.index + 1,
    within:
      branch === undefined
        ? { kind: "otherwise", holder, around }
        : { kind: "branch", holder, name: trimSpace(branch.name), position: place.list + 1, around },
  };
}

// The way each step branch of a run took, by its ID; a pod of an earlier release does not say (undefined).
export function runWays(steps: readonly WorkflowRunStep[]): ReadonlyMap<string, WorkflowRunBranch> {
  return new Map(steps.flatMap((entry) => (entry.branch == null ? [] : [[entry.stepId, entry.branch] as const])));
}

// The words for where a step stands, from the messages: "in “Approved”", "in branch 2", "in otherwise", and a list
// inside a branch inside a branch with the one around it.
export interface WithinWords {
  branch: (values: { name: string }) => string;
  numbered: (values: { position: number }) => string;
  otherwise: string;
  around: (values: { within: string; outer: string }) => string;
}

// Where a step stands, in words: inside a step branch, in which branch, and inside a branch inside a branch, in which
// one around it too. The ways the run's step branches took name a branch as the run took it, as the line under the step
// branch does; one it did not take, the workflow as it is now.
export function withinText(
  words: WithinWords,
  within: StepWithin | null,
  ways: ReadonlyMap<string, WorkflowRunBranch>,
): string | null {
  if (within === null) {
    return null;
  }
  let text: string;
  if (within.kind === "otherwise") {
    text = words.otherwise;
  } else {
    const way = ways.get(within.holder);
    const name = way?.kind === "branch" && way.index === within.position - 1 ? (way.name ?? within.name) : within.name;
    text = name === "" ? words.numbered({ position: within.position }) : words.branch({ name });
  }
  const around = withinText(words, within.around, ways);
  return around === null ? text : words.around({ within: text, outer: around });
}

// A step by its position in its list, and inside a step branch also by where that list is.
export function positionText(
  texts: {
    plain: (values: { position: number }) => string;
    within: (values: { position: number; within: string }) => string;
  },
  words: WithinWords,
  { position, within }: StepLocation,
  ways: ReadonlyMap<string, WorkflowRunBranch>,
): string {
  const place = withinText(words, within, ways);
  return place === null ? texts.plain({ position }) : texts.within({ position, within: place });
}

// Whom a step that adds somebody means, by name or by what the variable holds.
function memberSummary(
  member: WorkflowStepMember | undefined,
  texts: SummaryTexts,
  names: SummaryNames,
  root: readonly WorkflowStep[],
): string {
  if (member?.kind === "member" && member.memberId !== undefined) {
    return names.member(member.memberId) ?? texts.other.someMember;
  }
  if (member?.kind === "variable" && member.variable !== undefined && member.variable !== "") {
    return variableLabel(member.variable, texts.variables, texts.stepVariables, false, root);
  }
  return texts.other.someMember;
}

// Which channel a step that adds somebody means.
function channelSummary(channel: WorkflowStepChannel | undefined, words: OtherStepWords, names: SummaryNames): string {
  if (channel?.kind === "run_channel") {
    return words.runChannel;
  }
  const name = channel?.conversationId === undefined ? null : names.channel(channel.conversationId);
  return name === null ? words.someChannel : words.channel({ name });
}

// A step that sends a message, by where it sends; a variable by whether it holds a member or a channel.
function sendSummary(
  step: MessageStep,
  texts: SummaryTexts,
  names: SummaryNames,
  trigger: WorkflowTrigger | undefined,
  root: readonly WorkflowStep[],
): string {
  const words =
    step.type === "send_buttons" ? texts.sendButtons : step.type === "form" ? texts.form : texts.sendMessage;
  const to = step.to;
  switch (to?.kind) {
    case undefined:
      return words.nowhere;
    case "run_channel":
      return words.runChannel;
    case "thread":
      return words.thread;
    case "channel": {
      const name = to.conversationId === undefined ? null : names.channel(to.conversationId);
      return name === null ? words.someChannel : words.channel({ name });
    }
    case "member": {
      const name = to.memberId === undefined ? null : names.member(to.memberId);
      return name === null ? words.someMember : words.member({ name });
    }
    case "variable": {
      if (to.variable === undefined || to.variable === "") {
        return words.someMember;
      }
      const label = variableLabel(to.variable, texts.variables, texts.stepVariables, false, root);
      const held =
        trigger === undefined
          ? undefined
          : variablesAt(trigger, root, step.id).find((known) => known.name === to.variable)?.type;
      return held === "channel" ? words.channelVariable({ label }) : words.variable({ label });
    }
    default:
      // A destination a newer version knows.
      return words.nowhere;
  }
}

export type WorkflowReason = InactiveReason | "unknown";

// A reason this client knows, or `unknown` for one a later server added.
export function reasonOf(value: string | null): WorkflowReason | null {
  if (value === null) {
    return null;
  }
  return INACTIVE_REASONS.find((known) => known === value) ?? "unknown";
}

export type WorkflowBadge = "draft" | "published" | "inactive";

// The state of a workflow as its badge shows it, and why it does not run: a draft is a draft, and says so only where it
// could not run even published (its bot was removed, or it needs a newer version); a published one that cannot run
// anywhere and one the system switched off do not run, with the reason.
export function workflowStatus(workflow: Pick<Workflow, "state" | "inactiveReason">): {
  badge: WorkflowBadge;
  reason: WorkflowReason | null;
} {
  const reason = reasonOf(workflow.inactiveReason);
  if (workflow.state === "draft") {
    return { badge: "draft", reason: reason === "bot_gone" || reason === "newer_version" ? reason : null };
  }
  if (workflow.state === "published" && reason === null) {
    return { badge: "published", reason: null };
  }
  return { badge: "inactive", reason: reason ?? "unknown" };
}

export type RunState = (typeof RUN_STATES)[number];

// A state this client knows; null for one a later server added, which shows by its code.
export function runState(state: string): RunState | null {
  return RUN_STATES.find((known) => known === state) ?? null;
}

// Why a run failed, as far as this client knows the reason; another one counts as `error`.
export function runFailure(failure: string | null): RunFailure | null {
  if (failure === null) {
    return null;
  }
  return RUN_FAILURES.find((known) => known === failure) ?? "error";
}

// A run that has not ended can be cancelled; the end time says so, also for a state this client does not know.
export function runOpen(run: { endedAt: string | null }): boolean {
  return run.endedAt === null;
}

interface ChannelLike {
  kind: ConversationKind;
  membership: Schema<"ConversationMembership"> | null;
  archivedAt: string | null;
}

export interface ChannelWorkflowRights {
  // See what is switched on in the channel and start it: everybody who belongs to it, except a guest (3.3).
  see: boolean;
  // Switch workflows on and off there and open their editor: whoever manages bots manages workflows too (3.3).
  manage: boolean;
  // Switch one on: who also may add others to the channel and post in it, as long as it is not archived; the bot joins
  // it.
  activate: boolean;
}

export function channelWorkflowRights(space: Standing, channel: ChannelLike): ChannelWorkflowRights {
  const see =
    (channel.kind === "public" || channel.kind === "private") &&
    channel.membership !== null &&
    seesWholeSpace(space.membership.role);
  const manage = see && can(space, "integrations.manage");
  return {
    see,
    manage,
    activate:
      manage &&
      channel.archivedAt === null &&
      canPost(channel) &&
      canAddToChannel(space, channel.membership !== null, channel.kind === "public"),
  };
}

// The channels the editor offers to switch a workflow on in: the person's own channels that are not archived, in which
// they may post and where it is not switched on yet, by name. Being in a channel lets one add others to it (3.5).
export function activatableChannels<C extends ChannelLike & { id: string; name: string | null }>(
  conversations: readonly C[],
  active: ReadonlySet<string>,
): C[] {
  return conversations
    .filter(
      (conversation) =>
        (conversation.kind === "public" || conversation.kind === "private") &&
        conversation.membership !== null &&
        conversation.archivedAt === null &&
        canPost(conversation) &&
        !active.has(conversation.id),
    )
    .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
}

// Whether the editor offers a new address for a channel the workflow is switched on in: only where the person may post
// (3.5). A channel they do not belong to is not in their list; there the server decides.
export function offersNewAddress(
  conversations: readonly (ChannelLike & { id: string })[],
  conversationId: string,
): boolean {
  const channel = conversations.find((entry) => entry.id === conversationId);
  return channel === undefined || canPost(channel);
}

export interface OwnChannel {
  id: string;
  name: string;
  // Whether the person may post there (3.5): only then do they let a workflow send into it.
  canPost: boolean;
}

// The person's channels that can take the bot of a workflow, by name: those they belong to, not archived (3.25).
export function ownChannels(
  conversations: readonly (ChannelLike & { id: string; name: string | null })[],
): OwnChannel[] {
  return conversations
    .filter(
      (entry) =>
        (entry.kind === "public" || entry.kind === "private") && entry.membership !== null && entry.archivedAt === null,
    )
    .map((entry) => ({ id: entry.id, name: entry.name ?? "", canPost: canPost(entry) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// The channels a step offers to send into. The one chosen already stays, also where the person may no longer post.
export function sendableChannels(channels: readonly OwnChannel[], chosenId: string | undefined): OwnChannel[] {
  return channels.filter((channel) => channel.canPost || channel.id === chosenId);
}

// A published workflow as a channel lists it once it is switched on there: its bot joins with it, so one that starts by
// hand can be started. The channel's own answer follows and says what holds.
export function channelEntry(
  workflow: Pick<Workflow, "id" | "name" | "emoji" | "description" | "trigger" | "steps">,
): Schema<"ChannelWorkflow"> {
  const { id, name, emoji, description, trigger, steps } = workflow;
  return {
    id,
    name,
    emoji,
    description,
    trigger,
    startable: trigger.kind === "manual",
    form: startFormOf(trigger, steps),
    hosts: hostsCalled(steps),
    sendsMessageText: sendsMessageText(steps),
  };
}

// A workflow as a save answers it, without the secret it may carry: the secret is shown once and is never kept.
export function withoutSecret(saved: Schema<"SavedWorkflow">): Workflow {
  const { secret: _, ...workflow } = saved;
  return workflow;
}

// A workflow as its creation answers it, without the secret and the places that still need a choice: neither is kept
// with the record.
export function withoutCreation(created: Schema<"CreatedWorkflow">): Workflow {
  const { secret: _, gaps: __, ...workflow } = created;
  return workflow;
}

// The examples the call of an address hands over, by the type of the variable: a text from the language catalogs, the
// rest real values of the person and the channel (`WorkflowAddress`).
export type HookSamples = Readonly<Record<TriggerVariableType, string>>;

// The object a call of an address sends, with an example for each declared variable that has a key: what `curl` in the
// dialog of the address shows. Without any, an empty object, which starts the workflow as well.
export function hookCallExample(trigger: WorkflowTrigger, samples: HookSamples): Record<string, string> {
  const body: Record<string, string> = {};
  if (trigger.kind === "webhook") {
    for (const variable of trigger.variables) {
      if (variable.key !== "" && !Object.hasOwn(body, variable.key)) {
        body[variable.key] = samples[variable.type] ?? samples.text;
      }
    }
  }
  return body;
}

// What a stop request came to: the server returns a run that had ended already unchanged, as it ended.
export function cancellationOutcome(run: { state: string }): "cancelled" | "ended" {
  return run.state === "cancelled" ? "cancelled" : "ended";
}

// What the composer says about a list of workflows that could not be loaded: nothing for the 404 of a pod that does
// not know the routes yet (specification 9), the error for everything else.
export function startListProblem(error: unknown): unknown {
  return error === null || hasErrorCode(error, "not_found") ? null : error;
}

// The workflows the composer offers to start: those that start by hand and can be started now.
export function startableWorkflows<W extends Pick<Schema<"ChannelWorkflow">, "trigger" | "startable">>(
  workflows: readonly W[],
): W[] {
  return workflows.filter((workflow) => workflow.trigger.kind === "manual" && workflow.startable);
}

// "New workflow": its name and the bot it acts as, an existing one or one created with it (NEW_BOT).
export interface WorkflowCreateDraft {
  name: string;
  botId: string;
  botName: string;
}

export const NEW_BOT = "";

export const EMPTY_WORKFLOW_CREATE: WorkflowCreateDraft = { name: "", botId: NEW_BOT, botName: "" };

export function createDraftChanged(draft: WorkflowCreateDraft): boolean {
  return draft.name !== "" || draft.botId !== NEW_BOT || draft.botName !== "";
}

export function workflowNameProblem(name: string): "required" | "too_long" | null {
  const value = trimSpace(name);
  if (value === "") {
    return "required";
  }
  return lengthOf(value) > LIMITS.workflowNameLength ? "too_long" : null;
}

export function createProblems(draft: WorkflowCreateDraft): {
  name: "required" | "too_long" | null;
  botName: "required" | "too_long" | null;
} {
  return {
    name: workflowNameProblem(draft.name),
    botName: draft.botId === NEW_BOT ? botNameProblem(trimSpace(draft.botName)) : null,
  };
}

export function workflowCreateBody(draft: WorkflowCreateDraft, timeZone: string): Schema<"WorkflowCreate"> {
  const bot = draft.botId === NEW_BOT ? { bot: { name: trimSpace(draft.botName) } } : { botId: draft.botId };
  return {
    name: trimSpace(draft.name),
    timeZone,
    trigger: { kind: "manual" },
    steps: [],
    mentionChannel: false,
    ...bot,
  };
}

// The name "Duplicate" proposes: the name of the original as the language says a copy (`named`), with the original
// shortened where the whole would be longer than a workflow's name may be.
export function proposedCopyName(name: string, named: (values: { name: string }) => string): string {
  const original = trimSpace(name);
  const whole = named({ name: original });
  if (lengthOf(whole) <= LIMITS.workflowNameLength) {
    return whole;
  }
  const room = Math.max(LIMITS.workflowNameLength - lengthOf(named({ name: "" })), 0);
  return named({ name: trimSpace([...original].slice(0, room).join("")) });
}

// "New workflow" from a source: a file, a copy or a template, with the name and the bot the person chose. The trigger
// and the steps come from the source; so does the time zone, except where it is given (a template names none). A file
// and a template carry no permission to address everybody; a copy that does not say keeps it as the server reads the
// original, where the person may give it, since only who may use `@channel` sets it.
export function sourceCreateBody(
  draft: WorkflowCreateDraft,
  source: Schema<"WorkflowSource">,
  options: { timeZone?: string; mentionChannel?: boolean } = {},
): Schema<"WorkflowCreate"> {
  const bot = draft.botId === NEW_BOT ? { bot: { name: trimSpace(draft.botName) } } : { botId: draft.botId };
  return {
    name: trimSpace(draft.name),
    source,
    ...(options.mentionChannel === undefined ? {} : { mentionChannel: options.mentionChannel }),
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
    ...bot,
  };
}

// The time zone a new workflow proposes: the browser's, unless the server would not take its name.
export function proposedTimeZone(browser: string): string {
  return isZoneName(browser) ? browser : "UTC";
}
