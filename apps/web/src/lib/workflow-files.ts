import { LIMITS } from "../constants/limits.ts";
import { WEEKDAYS } from "../constants/weekdays.ts";
import {
  DELAY_UNITS,
  DESTINATION_KINDS,
  SCHEDULE_REPEATS,
  STEP_TYPES,
  TRIGGER_KINDS,
  TRIGGER_VARIABLE_TYPES,
} from "../constants/workflows.ts";
import type { Schema } from "../types/schema.ts";
import { FORM_FIELD_TYPES } from "./workflow-forms.ts";
import type { FieldProblem, SummaryNames } from "./workflows.ts";

// The file of a workflow (specification 3.25): what the web client reads of one before it hands it to the server, which
// reads it as the draft it becomes, and the places of such a draft that still need a choice. The client reads a file
// only as far as it shows what the file does; whatever else is wrong with it, the server says, and never less than the
// client would let through.

type WorkflowStep = Schema<"WorkflowStep">;
type WorkflowTrigger = Schema<"WorkflowTrigger">;
type WorkflowDestination = Schema<"WorkflowDestination">;
type WorkflowGap = Schema<"WorkflowGap">;

// The format the server writes and reads, and the version of it this client knows.
export const FILE_FORMAT = "nacho.workflow";
export const FILE_VERSION = 1;

// Why a file cannot become a workflow, as far as the client can tell: too large, no JSON object, another format, a
// version of a later release, one that is no version, or a file the browser could not read.
export type FileProblem = "too_large" | "not_json" | "format" | "later_version" | "version" | "unreadable";

// A step of a file as its preview shows it: one the client knows, or the type of one it does not, how deep it stands,
// and a key of its own in the preview.
export type PreviewLine = { depth: number; key: string } & ({ step: WorkflowStep } | { unknown: string });

// What a file does: its name, what starts it, its steps one per line, the hosts it calls, and the names it gives the
// members and channels its steps name.
export interface FilePreview {
  // More steps than a workflow may have, of which the lines show the first.
  tooMany: boolean;
  name: string;
  emoji: string;
  description: string;
  // The trigger, null where the client does not know its kind (`kind`).
  trigger: WorkflowTrigger | null;
  kind: string;
  steps: WorkflowStep[];
  lines: PreviewLine[];
  names: SummaryNames;
}

export type FileReading = { ok: true; preview: FilePreview } | { ok: false; problem: FileProblem };

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function oneOf<T extends string>(known: readonly T[], value: unknown): T | undefined {
  return known.find((candidate) => candidate === value);
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// The names a file gives what its steps name, by ID; a name of null or of another kind is none.
function namesOf(value: unknown): Map<string, string> {
  const found = new Map<string, string>();
  for (const entry of list(value)) {
    const id = isObject(entry) ? text(entry.id) : undefined;
    const name = isObject(entry) ? text(entry.name) : undefined;
    if (id !== undefined && name !== undefined) {
      found.set(id, name);
    }
  }
  return found;
}

function destination(value: unknown): WorkflowDestination | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const kind = oneOf(DESTINATION_KINDS, value.kind);
  if (kind === undefined) {
    return undefined;
  }
  const to: WorkflowDestination = { kind };
  const conversationId = text(value.conversationId);
  const memberId = text(value.memberId);
  const variable = text(value.variable);
  if (conversationId !== undefined) {
    to.conversationId = conversationId;
  }
  if (memberId !== undefined) {
    to.memberId = memberId;
  }
  if (variable !== undefined) {
    to.variable = variable;
  }
  return to;
}

// The trigger of a file as far as its preview shows it; null for a kind this client does not know.
function previewTrigger(value: unknown): WorkflowTrigger | null {
  if (!isObject(value)) {
    return null;
  }
  switch (oneOf(TRIGGER_KINDS, value.kind)) {
    case "manual":
      return { kind: "manual" };
    case "message_posted":
      return {
        kind: "message_posted",
        keywords: list(value.keywords).filter((keyword): keyword is string => typeof keyword === "string"),
        includeReplies: value.includeReplies === true,
      };
    case "reaction_added":
      return { kind: "reaction_added", emoji: text(value.emoji) ?? "" };
    case "member_joined":
      return { kind: "member_joined" };
    case "webhook":
      // Its variables tell what a later step sends to, a member or a channel.
      return {
        kind: "webhook",
        variables: list(value.variables).flatMap((variable) => {
          const type = isObject(variable) ? oneOf(TRIGGER_VARIABLE_TYPES, variable.type) : undefined;
          return isObject(variable) && type !== undefined
            ? [{ key: text(variable.key) ?? "", type, required: variable.required === true }]
            : [];
        }),
      };
    case "schedule":
      return {
        kind: "schedule",
        repeat: oneOf(SCHEDULE_REPEATS, value.repeat) ?? "daily",
        time: text(value.time) ?? "",
        weekdays: list(value.weekdays).flatMap((day) => oneOf(WEEKDAYS, day) ?? []),
      };
    case undefined:
      return null;
  }
}

// A step of a file with what its one line shows, as the editor's summary reads it; the type of a step this client does
// not know otherwise. The steps of a step branch follow it one level deeper.
function previewList(value: unknown, depth: number, lines: PreviewLine[], counter: { next: number }): WorkflowStep[] {
  const steps: WorkflowStep[] = [];
  for (const raw of list(value)) {
    // Beyond the steps a workflow may have the server refuses the file: the preview stops there.
    if (counter.next >= LIMITS.stepsPerWorkflow) {
      counter.next++;
      continue;
    }
    // A step of a file has no ID; the preview gives it one of its own, which nothing else sees.
    const id = `preview-${counter.next++}`;
    if (!isObject(raw)) {
      lines.push({ depth, key: id, unknown: "" });
      continue;
    }
    const step = previewStep(raw, id, depth, lines, counter);
    if (step === null) {
      lines.push({ depth, key: id, unknown: text(raw.type) ?? "" });
      continue;
    }
    steps.push(step);
  }
  return steps;
}

function previewStep(
  raw: JsonObject,
  id: string,
  depth: number,
  lines: PreviewLine[],
  counter: { next: number },
): WorkflowStep | null {
  const to = destination(raw.to);
  const withTo = to === undefined ? {} : { to };
  const key = text(raw.key);
  const withKey = key === undefined ? {} : { key };
  let step: WorkflowStep;
  switch (raw.type) {
    case "send_message":
      step = { id, type: "send_message", ...withTo };
      break;
    case "send_buttons":
      step = { id, type: "send_buttons", ...withKey, ...withTo };
      break;
    case "form":
      // The key and the types of its fields tell what a later step sends to, a member or a channel.
      step = {
        id,
        type: "form",
        title: text(raw.title) ?? "",
        ...withKey,
        fields: list(raw.fields).flatMap((field) => {
          const type = isObject(field) ? oneOf(FORM_FIELD_TYPES, field.type) : undefined;
          return isObject(field) && type !== undefined
            ? [{ key: text(field.key) ?? "", label: text(field.label) ?? "", type, required: field.required === true }]
            : [];
        }),
        ...withTo,
      };
      break;
    case "delay": {
      const unit = oneOf(DELAY_UNITS, raw.unit);
      const amount = typeof raw.amount === "number" && Number.isInteger(raw.amount) ? raw.amount : undefined;
      step = { id, type: "delay", ...(unit === undefined || amount === undefined ? {} : { unit, amount }) };
      break;
    }
    case "condition":
      // Only how many comparisons it has shows, never what they compare.
      step = {
        id,
        type: "condition",
        conditions: list(raw.conditions).map(() => ({ variable: "", operator: "equals" })),
      };
      break;
    case "add_reaction":
      step = { id, type: "add_reaction", emoji: text(raw.emoji) ?? "" };
      break;
    case "add_to_channel": {
      const member = isObject(raw.member) ? raw.member : {};
      const channel = isObject(raw.channel) ? raw.channel : {};
      const memberKind = member.kind === "member" || member.kind === "variable" ? member.kind : undefined;
      const channelKind = channel.kind === "run_channel" || channel.kind === "channel" ? channel.kind : undefined;
      const memberId = text(member.memberId);
      const variable = text(member.variable);
      const conversationId = text(channel.conversationId);
      step = {
        id,
        type: "add_to_channel",
        ...(memberKind === undefined
          ? {}
          : {
              member: {
                kind: memberKind,
                ...(memberId === undefined ? {} : { memberId }),
                ...(variable === undefined ? {} : { variable }),
              },
            }),
        ...(channelKind === undefined
          ? {}
          : { channel: { kind: channelKind, ...(conversationId === undefined ? {} : { conversationId }) } }),
      };
      break;
    }
    case "web_request":
      step = {
        id,
        type: "web_request",
        ...withKey,
        url: text(raw.url) ?? "",
        data: list(raw.data).flatMap((field) =>
          isObject(field) ? [{ key: text(field.key) ?? "", text: text(field.text) ?? "" }] : [],
        ),
      };
      break;
    case "branch": {
      lines.push({ depth, key: id, step: { id, type: "branch", branches: [], otherwise: [] } });
      // Deeper than steps branch may nest the server refuses the file anyway: the preview goes no deeper, so that a
      // file of thousands of levels costs nothing.
      if (depth >= LIMITS.branchLevels) {
        return { id, type: "branch", branches: [], otherwise: [] };
      }
      const at = lines.length - 1;
      const branches = list(raw.branches).map((branch) => ({
        name: isObject(branch) ? (text(branch.name) ?? "") : "",
        conditions: [],
        steps: previewList(isObject(branch) ? branch.steps : [], depth + 1, lines, counter),
      }));
      const otherwise = previewList(raw.otherwise, depth + 1, lines, counter);
      const split: WorkflowStep = { id, type: "branch", branches, otherwise };
      lines[at] = { depth, key: id, step: split };
      return split;
    }
    default:
      return null;
  }
  lines.push({ depth, key: id, step });
  return step;
}

// Reads a file as the person chose it: at most `workflowFileBytes` bytes (`bytes`, as the file says) of one JSON object
// of the format the server writes and a version this client knows. What the file does it reads leniently: a value of
// another kind counts as missing, and a step or a trigger this client does not know shows by its type. Whether the
// server takes it, the server says.
export function readWorkflowFile(content: string, bytes: number): FileReading {
  if (bytes > LIMITS.workflowFileBytes) {
    return { ok: false, problem: "too_large" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { ok: false, problem: "not_json" };
  }
  if (!isObject(parsed)) {
    return { ok: false, problem: "not_json" };
  }
  if (parsed.format !== FILE_FORMAT) {
    return { ok: false, problem: "format" };
  }
  const version = parsed.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return { ok: false, problem: "version" };
  }
  if (version > FILE_VERSION) {
    return { ok: false, problem: "later_version" };
  }
  const trigger = previewTrigger(parsed.trigger);
  const lines: PreviewLine[] = [];
  const counter = { next: 0 };
  const steps = previewList(parsed.steps, 0, lines, counter);
  const members = namesOf(parsed.members);
  const channels = namesOf(parsed.channels);
  return {
    ok: true,
    preview: {
      tooMany: counter.next > LIMITS.stepsPerWorkflow,
      name: text(parsed.name) ?? "",
      emoji: text(parsed.emoji) ?? "",
      description: text(parsed.description) ?? "",
      trigger,
      kind: isObject(parsed.trigger) ? (text(parsed.trigger.kind) ?? "") : "",
      steps,
      lines,
      names: {
        channel: (id) => channels.get(id) ?? null,
        member: (id) => members.get(id) ?? null,
      },
    },
  };
}

// The type of a step a field error of the server names inside a file (`source.file.steps[2].type`), read from the
// file itself, so that the refusal can say which type this installation does not know; null for another field.
export function refusedType(content: string, field: string): string | null {
  const match = /^source\.file\.(steps(?:\[\d+\](?:\.branches\[\d+\]\.steps|\.otherwise)?)*\[\d+\])\.type$/.exec(field);
  const trigger = field === "source.file.trigger.kind";
  if (match === null && !trigger) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  if (trigger) {
    return isObject(parsed) && isObject(parsed.trigger) ? (text(parsed.trigger.kind) ?? null) : null;
  }
  const found = valueAt(parsed, match?.[1] ?? "");
  return isObject(found) ? (text(found.type) ?? null) : null;
}

// The value at a path as a field error names it (`steps[2].to.conversationId`) inside a JSON value; undefined where it
// leads nowhere.
export function valueAt(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const part of path.split(".")) {
    const match = /^([A-Za-z_][\w]*)((?:\[\d+\])*)$/.exec(part);
    if (match === null || !isObject(current)) {
      return undefined;
    }
    current = current[match[1] ?? ""];
    for (const index of (match[2] ?? "").matchAll(/\[(\d+)\]/g)) {
      if (!Array.isArray(current)) {
        return undefined;
      }
      current = current[Number(index[1])];
    }
  }
  return current;
}

// What a place that still needs a choice is: a channel, a member, an address, or a mention in a text that is now the
// name it had.
export type GapKind = "channel" | "member" | "address" | "text";

export function gapKind(field: string): GapKind {
  if (field.endsWith(".conversationId")) {
    return "channel";
  }
  if (field.endsWith(".memberId") || field.endsWith(".memberIds")) {
    return "member";
  }
  if (field.endsWith(".url")) {
    return "address";
  }
  return "text";
}

// The path of the step a place belongs to (`steps[2].branches[0].steps[1]`), as the editor names a step's card.
export function gapStep(field: string): string | null {
  const match = /^(steps(?:\[\d+\](?:\.branches\[\d+\]\.steps|\.otherwise))*\[\d+\])\./.exec(field);
  return match?.[1] ?? null;
}

// A place a draft from a file, a copy or a template still needs, held by the step it belongs to, so that it follows
// the step when the step moves and goes with it: the step's ID, the field inside the step, and what stood there when
// the draft was created.
export interface TrackedGap {
  gap: WorkflowGap;
  step: string;
  inner: string;
  arrived: unknown;
  // For a place inside a branch of a step branch, the name that branch had: a branch moved up or down is found by it.
  branch?: string;
}

// The places of an answer, held by their steps in the draft as it was created; a place outside a step is none.
export function trackGaps(gaps: readonly WorkflowGap[], arrived: readonly WorkflowStep[]): TrackedGap[] {
  return gaps.flatMap((gap) => {
    const path = gapStep(gap.field);
    const step = path === null ? undefined : valueAt({ steps: arrived }, path);
    if (path === null || !isObject(step) || typeof step.id !== "string") {
      return [];
    }
    const inner = gap.field.slice(path.length + 1);
    const held = /^branches\[(\d+)\]\./.exec(inner);
    const branch = held === null ? undefined : valueAt(step, `branches[${held[1]}].name`);
    return [
      {
        gap,
        step: step.id,
        inner,
        arrived: valueAt(step, inner),
        ...(typeof branch === "string" && branch !== "" ? { branch } : {}),
      },
    ];
  });
}

// The path of every step of a tree by its ID, as a field error names it.
export function stepPaths(
  steps: readonly WorkflowStep[],
  prefix = "steps",
  into = new Map<string, string>(),
): Map<string, string> {
  for (const [index, step] of steps.entries()) {
    const path = `${prefix}[${index}]`;
    into.set(step.id, path);
    if (step.type === "branch") {
      for (const [at, branch] of step.branches.entries()) {
        stepPaths(branch.steps, `${path}.branches[${at}].steps`, into);
      }
      stepPaths(step.otherwise, `${path}.otherwise`, into);
    }
  }
  return into;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// The field of a place inside its step as it stands now: inside a branch, in the branch that has the name its branch
// had, if exactly one has it, or where it was if that branch still has the name there; null once its branch is gone.
function anchored(place: TrackedGap, step: unknown): string | null {
  if (place.branch === undefined || !isObject(step) || !Array.isArray(step.branches)) {
    return place.inner;
  }
  const branches: unknown[] = step.branches;
  const named = branches.flatMap((branch, index) => (isObject(branch) && branch.name === place.branch ? [index] : []));
  if (named.length === 1) {
    return place.inner.replace(/^branches\[\d+\]/, `branches[${named[0]}]`);
  }
  const was = /^branches\[(\d+)\]/.exec(place.inner);
  const there = was === null ? undefined : branches[Number(was[1])];
  return isObject(there) && there.name === place.branch && named.length > 1 ? place.inner : null;
}

// The places a draft still needs, as long as they need it, each at the field where its step stands now: a channel, a
// member or an address while publishing still asks for it there (`complete`, the draft's problems as publishing sees
// them), inside a branch in the branch that has the name its branch had; a member left out of a list that still names
// others, and a text with a mention that became a name, while they stay as they came. A place whose step is gone, or
// that was chosen, is gone.
export function openGaps(
  tracked: readonly TrackedGap[],
  complete: readonly FieldProblem[],
  steps: readonly WorkflowStep[],
): WorkflowGap[] {
  const paths = stepPaths(steps);
  const required = complete.filter((problem) => problem.code === "required").map((problem) => problem.field);
  const placed = tracked.map((place) => {
    const path = paths.get(place.step);
    if (path === undefined) {
      return null;
    }
    const inner = anchored(place, valueAt({ steps }, path));
    if (inner === null) {
      return null;
    }
    const field = `${path}.${inner}`;
    if (gapKind(field) === "text" || field.endsWith(".memberIds")) {
      const unchanged = sameValue(valueAt({ steps }, field), place.arrived);
      const open = unchanged || (field.endsWith(".memberIds") && required.includes(field));
      return { field, asked: open ? [field] : [], own: true };
    }
    return { field, asked: required.includes(field) ? [field] : [], own: false };
  });
  // A place stays at its own field while publishing still asks for it there, and goes once it is chosen or gone; it never
  // passes to another field, which an import did not leave empty.
  return tracked.flatMap((place, index) => {
    const at = placed[index];
    return at === null || at === undefined || !at.asked.includes(at.field) ? [] : [{ ...place.gap, field: at.field }];
  });
}

// The open places as the fields show them: each field once, where publishing would refuse it as it is. A text, or a
// list that still names others, the notice names instead.
export function gapProblems(open: readonly WorkflowGap[], complete: readonly FieldProblem[]): FieldProblem[] {
  const fields = new Set(
    open
      .map((gap) => gap.field)
      .filter((field) => complete.some((problem) => problem.field === field && problem.code === "required")),
  );
  return [...fields].map((field) => ({ field, code: "required" }));
}

// Whether a step, by its path, holds an open place: its card opens.
export function holdsGap(open: readonly WorkflowGap[], stepPath: string): boolean {
  return open.some((gap) => gap.field.startsWith(`${stepPath}.`));
}

// Why the server refused to make a draft from a source, as "New workflow" says it at the source's field: the file as a
// whole, its size, its format, its version, a step or a trigger this installation does not know (named from the file),
// another field of it, a template that is not offered, or a workflow to copy that is gone.
export type SourceRefusal =
  | { kind: "file" | "too_long" | "format" | "version" | "template" | "copy" | "draft_too_long" }
  | { kind: "step" | "trigger"; type: string }
  | { kind: "field" | "draft"; field: string };

// The first refusal of a source among the field errors of an answer; null if it names none. content is the file as it
// was sent, to name a type the server does not know.
export function sourceRefusal(
  fields: readonly { field: string; code: string }[],
  content: string | null,
): SourceRefusal | null {
  for (const { field, code } of fields) {
    if (field !== "source" && !field.startsWith("source.")) {
      continue;
    }
    switch (field) {
      case "source":
        return { kind: "draft_too_long" };
      case "source.file":
        return { kind: code === "too_long" ? "too_long" : "file" };
      case "source.file.format":
        return { kind: "format" };
      case "source.file.version":
        return { kind: "version" };
      case "source.key":
        return { kind: "template" };
      case "source.workflowId":
        return { kind: "copy" };
    }
    // A type this client knows is refused for where it stands (a step branch too deep), not for being unknown.
    const trigger = field === "source.file.trigger.kind";
    const type = content === null ? null : refusedType(content, field);
    const known = trigger ? TRIGGER_KINDS.some((kind) => kind === type) : STEP_TYPES.some((kind) => kind === type);
    if (type !== null && !known) {
      return trigger ? { kind: "trigger", type } : { kind: "step", type };
    }
    return field.startsWith("source.file.")
      ? { kind: "field", field: field.slice("source.file.".length) }
      : { kind: "draft", field: field.slice("source.".length) };
  }
  return null;
}

// The field of a text place, by the test ID its fields carry in a step's card and its position among them: the text of
// a message, a field of the data of a call; null for another text, which takes the card's first field.
export function textControl(field: string): { testId: string; index: number } | null {
  const step = gapStep(field);
  if (step === null) {
    return null;
  }
  const inner = field.slice(step.length);
  if (inner === ".text") {
    return { testId: "step-text", index: 0 };
  }
  const data = /^\.data\[(\d+)\]\.text$/.exec(inner);
  return data === null ? null : { testId: "step-data-text", index: Number(data[1]) };
}

// Gives focus to a place that still needs a choice, inside the steps of the editor (region): in the card of its step,
// the control next to the first field that is marked, the first field of a text that came with a mention, or the
// card's first control.
export function focusGap(region: HTMLElement, field: string): void {
  const step = gapStep(field);
  const card = step === null ? null : region.querySelector<HTMLElement>(`[data-path="${CSS.escape(step)}"]`);
  if (card === null) {
    return;
  }
  if (gapKind(field) === "text") {
    // The text of a message has a field of its own, and so has each field of the data of a call; another text, the
    // card's first field.
    const control = textControl(field);
    const own =
      control === null
        ? null
        : (card.querySelectorAll<HTMLElement>(`[data-testid="${control.testId}"]`)[control.index] ?? null);
    (own ?? card.querySelector<HTMLElement>("textarea, input") ?? card.querySelector<HTMLElement>("button"))?.focus();
    return;
  }
  const controls = "input, select, textarea, button";
  // The marked field says so in a line of its own; the control it belongs to stands around it.
  const marked = card.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"][data-code]');
  let holder: HTMLElement | null = marked?.matches(controls) === true ? marked : (marked?.parentElement ?? null);
  while (holder !== null && holder !== card && !holder.matches(controls)) {
    const control = holder.querySelector<HTMLElement>(controls);
    if (control !== null) {
      holder = control;
      break;
    }
    holder = holder.parentElement;
  }
  (holder !== null && holder !== card ? holder : card.querySelector<HTMLElement>("button"))?.focus();
}

// Where "New workflow" starts: from nothing, from a template, from a file.
export type CreateWay = "empty" | "template" | "file";

// A file the person chose: its name, what it holds, and what the client reads of it; both null while it is being read.
export interface ChosenFile {
  name: string;
  content: string | null;
  reading: FileReading | null;
}

interface CreateNames {
  name: string;
  botName: string;
}

// The names of a new workflow and of its new bot once a template or a file is chosen: its name, wherever the person
// has not written one of their own, which is a name that is empty or that the last template or file put there
// (`before`).
export function filledNames(current: CreateNames, before: CreateNames, name: string): CreateNames {
  return {
    name: current.name === "" || current.name === before.name ? name : current.name,
    botName: current.botName === "" || current.botName === before.botName ? name : current.botName,
  };
}

// Where a refusal of a file stands, in words: the step by its position in each list down to it ("step 3, branch 1,
// step 2"), from the path the server names (`steps[2].branches[0].steps[1].text`); the path itself where it names no
// step.
export function refusedPlace(
  field: string,
  words: {
    step: (values: { position: number }) => string;
    branch: (values: { position: number }) => string;
    otherwise: string;
    separator: string;
  },
): string {
  // A refusal of a step itself names the step's path alone (`steps[0]`).
  const step = gapStep(`${field}.`);
  if (step === null) {
    return field;
  }
  const parts: string[] = [];
  for (const [, list, branch, index] of step.matchAll(/(steps|\.branches\[(\d+)\]\.steps|\.otherwise)\[(\d+)\]/g)) {
    if (list === ".otherwise") {
      parts.push(words.otherwise);
    } else if (branch !== undefined) {
      parts.push(words.branch({ position: Number(branch) + 1 }));
    }
    parts.push(words.step({ position: Number(index) + 1 }));
  }
  return parts.join(words.separator);
}
