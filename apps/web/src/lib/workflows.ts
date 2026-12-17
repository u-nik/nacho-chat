import { LIMITS } from "../constants/limits.ts";
import { INACTIVE_REASONS, RUN_FAILURES, RUN_STATES } from "../constants/workflows.ts";
import type { Schema } from "../types/schema.ts";
import { type FieldErrorCode, hasErrorCode } from "./api/errors.ts";
import { botNameProblem } from "./bots.ts";
import { decodeMentions, encodeMentions } from "./mentions.ts";
import { canAddToChannel, canManageBots, seesWholeSpace } from "./permissions.ts";
import { lengthOf, storedText, trimSpace } from "./text.ts";
import { iconProblem } from "./validation.ts";

// Workflows in the web client (specification 3.25). The checks mirror the server's and are never stricter.

type Role = Schema<"Role">;
type ConversationKind = Schema<"ConversationKind">;
type Workflow = Schema<"Workflow">;
type WorkflowStep = Schema<"WorkflowStep">;
type WorkflowTrigger = Schema<"WorkflowTrigger">;
type WorkflowDestination = Schema<"WorkflowDestination">;
type InactiveReason = Schema<"WorkflowInactiveReason">;
type RunFailure = Schema<"WorkflowRunFailure">;
type TriggerVariable = Schema<"WorkflowTriggerVariable">;
type TriggerVariableType = Schema<"WorkflowTriggerVariableType">;

export type VariableType = "member" | "channel" | "time" | "text";

export interface Variable {
  name: string;
  type: VariableType;
}

// What each kind of trigger provides to every step; `workflow.name` comes with every trigger. The text and the link of
// a message are texts: a run reads them when a step runs.
const TRIGGER_VARIABLES: Record<WorkflowTrigger["kind"], readonly Variable[]> = {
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
  const own = [...(TRIGGER_VARIABLES[trigger.kind] ?? [])];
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

// A trigger of this kind as the editor starts it: without keywords or an emoji, which publishing asks for.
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
  }
}

// A new variable of the trigger `webhook`: a text that a call may leave out, without a key yet.
export function newTriggerVariable(): TriggerVariable {
  return { key: "", type: "text", required: false };
}

// The labels of the variables for a trigger: `trigger.member` is somebody else for each kind, whoever started the run,
// wrote the message, reacted or joined; a variable a call hands over goes by its key.
export function variableLabels(
  trigger: WorkflowTrigger,
  labels: Readonly<Record<string, string>>,
  members: Readonly<Partial<Record<WorkflowTrigger["kind"], string>>>,
  data: (key: string) => string,
): Readonly<Record<string, string>> {
  const member = members[trigger.kind];
  const all: Record<string, string> = member === undefined ? { ...labels } : { ...labels, "trigger.member": member };
  for (const variable of triggerVariables(trigger)) {
    if (variable.name.startsWith(DATA_VARIABLE)) {
      all[variable.name] = data(variable.name.slice(DATA_VARIABLE.length));
    }
  }
  return all;
}

// The lists of steps a step holds itself. No type holds any yet; `allSteps` and `variablesAt` follow them already, the
// checks of a draft and the texts of `withMentionChannel` will once a type holds some.
export function innerLists(step: WorkflowStep): readonly (readonly WorkflowStep[])[] {
  switch (step.type) {
    case "send_message":
      return [];
  }
}

// Every step of the tree, a step before the steps it holds.
export function allSteps(steps: readonly WorkflowStep[]): WorkflowStep[] {
  return steps.flatMap((step) => [step, ...innerLists(step).flatMap((list) => allSteps(list))]);
}

// What a step provides to the steps that certainly run after it, as `steps.<key>.<name>`. No type does yet.
function providedBy(step: WorkflowStep): readonly Variable[] {
  switch (step.type) {
    case "send_message":
      return [];
  }
}

// The steps that certainly ran before the step with this ID: the earlier ones of its list, the step that holds the list
// and the earlier ones of that one's list, outward. Null if no step has this ID.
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
  return [...triggerVariables(trigger), ...(stepsBefore(steps, stepId) ?? []).flatMap(providedBy)];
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
// with its destination and its text, and every placeholder the name of a variable that is available at its step.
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
  if (allSteps(draft.steps).length > LIMITS.stepsPerWorkflow) {
    add("steps", "too_long");
    return problems;
  }
  triggerProblems(draft.trigger, complete, add);
  if (complete && draft.steps.length === 0) {
    add("steps", "required");
  }
  for (const [index, step] of draft.steps.entries()) {
    const available = variablesAt(draft.trigger, draft.steps, step.id);
    stepProblems(step, `steps[${index}]`, available, hasMessage(draft.trigger.kind), complete, add);
  }
  return problems;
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

function stepProblems(
  step: WorkflowStep,
  path: string,
  available: readonly Variable[],
  withMessage: boolean,
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  switch (step.type) {
    case "send_message": {
      const text = storedText(step.text ?? "");
      if (lengthOf(text) > LIMITS.messageLength) {
        add(`${path}.text`, "too_long");
      } else if (complete && text === "") {
        add(`${path}.text`, "required");
      } else if (complete && placeholders(text).some((name) => !available.some((known) => known.name === name))) {
        add(`${path}.text`, "invalid");
      }
      destinationProblems(step.to, `${path}.to`, available, withMessage, complete, add);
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
      } else if (!available.some((known) => known.name === to.variable && known.type === "member")) {
        // A direct message goes to a member: only a variable that holds one names its recipient.
        add(`${path}.variable`, "invalid");
      }
  }
}

// A step's text as its field shows it: `@channel` and `@here` by name. Other IDs stay as they are, since the field knows
// no names for them, and go out again like that.
export function stepTextField(stored: string): string {
  return decodeMentions(stored, [], () => null).text;
}

// A step's text as the server stores it: `@channel` and `@here` become what they stand for where the workflow may
// address everybody, as in the composer of somebody who may (3.25); otherwise they stay text.
export function storedStepText(field: string, mentionChannel: boolean): string {
  return encodeMentions(field, [], mentionChannel);
}

// "May address everybody" switched on or off: the texts of the steps follow, so that what a step says matches what the
// workflow may do.
export function withMentionChannel(draft: WorkflowDraft, mentionChannel: boolean): WorkflowDraft {
  const recode = (step: WorkflowStep): WorkflowStep =>
    step.text === undefined ? step : { ...step, text: storedStepText(stepTextField(step.text), mentionChannel) };
  return { ...draft, mentionChannel, steps: draft.steps.map(recode) };
}

// The problem with this one field; the first, if there are several.
export function problemAt(problems: readonly FieldProblem[], field: string): FieldErrorCode | null {
  return problems.find((problem) => problem.field === field)?.code ?? null;
}

// Whether something within this part of the record has a problem: the step `steps[2]` for `steps[2].to.memberId`.
export function hasProblemUnder(problems: readonly FieldProblem[], path: string): boolean {
  return problems.some(
    (problem) => problem.field === path || problem.field.startsWith(`${path}.`) || problem.field.startsWith(`${path}[`),
  );
}

// The problems of the person's input first, then those the server named for fields the input does not name itself.
export function mergeProblems(local: readonly FieldProblem[], server: readonly FieldProblem[]): FieldProblem[] {
  return [...local, ...server.filter((problem) => problemAt(local, problem.field) === null)];
}

// A new step of this type, with the ID the client chooses for it. A message goes to the run's channel until the person
// chooses another destination.
export function newStep(type: WorkflowStep["type"], id: string): WorkflowStep {
  switch (type) {
    case "send_message":
      return { id, type, to: { kind: "run_channel" }, text: "" };
  }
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
  message_posted: (keywords: string) => string;
  reaction_added: (emoji: string) => string;
  member_joined: string;
  webhook: string;
}

// What starts a workflow, in a sentence for everybody in a channel it is switched on in. Null for the start by hand,
// which the list says otherwise, and for a kind this client does not know.
export function triggerDetail(trigger: WorkflowTrigger, texts: TriggerDetailTexts): string | null {
  switch (trigger.kind) {
    case "message_posted":
      return texts.message_posted(
        trigger.keywords
          .map(trimSpace)
          .filter((keyword) => keyword !== "")
          .join(", "),
      );
    case "reaction_added":
      return texts.reaction_added(trigger.emoji);
    case "member_joined":
      return texts.member_joined;
    case "webhook":
      return texts.webhook;
    case "manual":
      return null;
  }
  return null;
}

// The words a summary is built from; the language catalogs hold them.
export interface SummaryTexts {
  sendMessage: {
    runChannel: string;
    thread: string;
    channel: (name: string) => string;
    someChannel: string;
    member: (name: string) => string;
    someMember: string;
    variable: (label: string) => string;
    nowhere: string;
  };
  variables: Readonly<Record<string, string>>;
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

// A variable by what it means, where the catalog knows it; otherwise by its name.
export function variableLabel(name: string, labels: Readonly<Record<string, string>>): string {
  return labelFor(labels, name) ?? name;
}

// A step in one line, as its card shows it closed: "Send a message to #general".
export function stepSummary(step: WorkflowStep, texts: SummaryTexts, names: SummaryNames): string {
  switch (step.type) {
    case "send_message": {
      const words = texts.sendMessage;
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
          return name === null ? words.someChannel : words.channel(name);
        }
        case "member": {
          const name = to.memberId === undefined ? null : names.member(to.memberId);
          return name === null ? words.someMember : words.member(name);
        }
        case "variable":
          return to.variable === undefined || to.variable === ""
            ? words.someMember
            : words.variable(variableLabel(to.variable, texts.variables));
      }
    }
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
// could not run even published (its bot was removed); a published one that cannot run anywhere and one the system
// switched off do not run, with the reason.
export function workflowStatus(workflow: Pick<Workflow, "state" | "inactiveReason">): {
  badge: WorkflowBadge;
  reason: WorkflowReason | null;
} {
  const reason = reasonOf(workflow.inactiveReason);
  if (workflow.state === "draft") {
    return { badge: "draft", reason: reason === "bot_gone" ? reason : null };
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

// Whoever may manage bots manages workflows (3.3); there is no setting of its own.
export function canManageWorkflows(role: Role, settings: { membersMayManageBots?: boolean }): boolean {
  return canManageBots(role, settings);
}

interface ChannelLike {
  kind: ConversationKind;
  membership: unknown;
  archivedAt: string | null;
}

export interface ChannelWorkflowRights {
  // See what is switched on in the channel and start it: everybody who belongs to it, except a guest (3.3).
  see: boolean;
  // Switch workflows on and off there and open their editor: whoever manages workflows.
  manage: boolean;
  // Switch one on: who also may add others to the channel, as long as it is not archived; the bot joins it.
  activate: boolean;
}

export function channelWorkflowRights(
  role: Role,
  settings: { membersMayManageBots?: boolean },
  channel: ChannelLike,
): ChannelWorkflowRights {
  const see =
    (channel.kind === "public" || channel.kind === "private") && channel.membership !== null && seesWholeSpace(role);
  const manage = see && canManageWorkflows(role, settings);
  return {
    see,
    manage,
    activate:
      manage &&
      channel.archivedAt === null &&
      canAddToChannel(role, channel.membership !== null, channel.kind === "public"),
  };
}

// The channels the editor offers to switch a workflow on in: the person's own channels that are not archived and
// where it is not switched on yet, by name. Being in a channel lets one add others to it (3.5).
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
        !active.has(conversation.id),
    )
    .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
}

// A published workflow as a channel lists it once it is switched on there: its bot joins with it, so one that starts by
// hand can be started. The channel's own answer follows and says what holds.
export function channelEntry(
  workflow: Pick<Workflow, "id" | "name" | "emoji" | "description" | "trigger">,
): Schema<"ChannelWorkflow"> {
  const { id, name, emoji, description, trigger } = workflow;
  return { id, name, emoji, description, trigger, startable: trigger.kind === "manual" };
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

// How the server spells the name of a time zone: UTC, or Area/Location as in the zone database.
const ZONE_NAME = /^(UTC|[A-Z][A-Za-z_+-]*(\/[A-Z0-9][A-Za-z0-9_+-]*)+)$/;
const ZONE_NAME_MAX_LENGTH = 64;

function isZoneName(name: string): boolean {
  return name.length <= ZONE_NAME_MAX_LENGTH && ZONE_NAME.test(name);
}

// The time zone a new workflow proposes: the browser's, unless the server would not take its name.
export function proposedTimeZone(browser: string): string {
  return isZoneName(browser) ? browser : "UTC";
}

// The zones the editor offers: UTC first, then those of the browser by name, and the workflow's own in any case.
export function timeZoneOptions(supported: readonly string[], current: string): string[] {
  const zones = new Set([...supported.filter(isZoneName), current]);
  zones.delete("UTC");
  return ["UTC", ...[...zones].sort()];
}
