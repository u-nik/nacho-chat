import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import { ApiError, clientError } from "../../src/lib/api/errors.ts";
import { codeReader } from "../../src/lib/markdown-syntax.ts";
import {
  activatableChannels,
  allSteps,
  cancellationOutcome,
  channelEntry,
  channelWorkflowRights,
  chooserKindsOffered,
  choosersOf,
  createDraftChanged,
  createProblems,
  DATA_VARIABLE,
  dataVariableType,
  dateRefusal,
  delayMaxAmount,
  destinationOf,
  draftProblems,
  EMPTY_WORKFLOW_CREATE,
  hasMessage,
  hasProblemUnder,
  hookCallExample,
  hostsCalled,
  innerLists,
  insertText,
  isDate,
  isStartForm,
  knowsWorkflow,
  locateStep,
  mergeProblems,
  messageSettingsProblem,
  moveItem,
  NEW_BOT,
  newStep,
  newTrigger,
  newTriggerVariable,
  offeredStepTypes,
  offersNewAddress,
  ownChannels,
  placeholderFor,
  placeholders,
  problemAt,
  proposedKey,
  proposedTimeZone,
  reasonOf,
  runFailure,
  runOpen,
  runState,
  scheduleNote,
  scheduleRefresh,
  sendableChannels,
  sendsDirect,
  sendsMessageText,
  startableWorkflows,
  startFormOf,
  startListProblem,
  stepNotAllowed,
  stepSummary,
  stepTextField as stepTextFieldOf,
  stepVariable,
  storedStepText as storedStepTextOf,
  todayIn,
  triggerDetail,
  variableLabel,
  variableLabels,
  variablesAt,
  webRequestUrlProblem,
  withDestination,
  withMentionChannel as withMentionChannelOf,
  withoutSecret,
  withRepeat,
  workflowCreateBody,
  workflowDraft,
  workflowStatus,
  workflowUpdate,
} from "../../src/lib/workflows.ts";
import { standing } from "./support/standing.mjs";

const codeIn = codeReader(true);
const stepTextField = (stored) => stepTextFieldOf(stored, codeIn);
const storedStepText = (field, mentionChannel) => storedStepTextOf(field, mentionChannel, codeIn);
const withMentionChannel = (draft, mentionChannel) => withMentionChannelOf(draft, mentionChannel, codeIn);

const MANUAL = { kind: "manual" };
const STEP_A = "00000000-0000-4000-8000-00000000000a";
const STEP_B = "00000000-0000-4000-8000-00000000000b";
const CHANNEL = "00000000-0000-4000-8000-0000000000c1";
const MEMBER = "00000000-0000-4000-8000-0000000000d1";

function send(id, to, text) {
  return { id, type: "send_message", ...(to === undefined ? {} : { to }), ...(text === undefined ? {} : { text }) };
}

function draft(steps, extra = {}) {
  return {
    name: "Hallo",
    emoji: "",
    description: "",
    timeZone: "UTC",
    trigger: MANUAL,
    steps,
    mentionChannel: false,
    ...extra,
  };
}

test("the trigger `manual` provides who started the run, the channel, the time and the workflow's name", () => {
  const variables = variablesAt(MANUAL, [send(STEP_A)], STEP_A);
  assert.deepEqual(variables, [
    { name: "trigger.member", type: "member" },
    { name: "trigger.channel", type: "channel" },
    { name: "trigger.time", type: "time" },
    { name: "workflow.name", type: "text" },
  ]);
  // No step provides variables yet: a later step has the same ones, and so does a step that does not exist.
  assert.deepEqual(variablesAt(MANUAL, [send(STEP_A), send(STEP_B)], STEP_B), variables);
  assert.deepEqual(variablesAt(MANUAL, [], STEP_B), variables);
});

test("placeholders are read as the server reads them", () => {
  assert.deepEqual(placeholders("Hallo {{trigger.member}}, willkommen in {{ trigger.channel }}!"), [
    "trigger.member",
    "trigger.channel",
  ]);
  // Each name once, in the order it first appears.
  assert.deepEqual(placeholders("{{a.b}} {{a.b}} {{c.d}}"), ["a.b", "c.d"]);
  // `\{{` writes two braces as text; braces that never close, or not on their line, stay text.
  assert.deepEqual(placeholders("\\{{trigger.member}} {{offen"), []);
  assert.deepEqual(placeholders("{{trigger.\nmember}}"), []);
  // Braces inside do not make a placeholder; the next pair may.
  assert.deepEqual(placeholders("{{a{b}} {{c.d}}"), ["c.d"]);
  // An empty placeholder names no variable, and publishing refuses it.
  assert.deepEqual(placeholders("{{ }}"), [""]);
});

test("a placeholder is written at the cursor, in place of a selection", () => {
  assert.equal(placeholderFor("trigger.member"), "{{trigger.member}}");
  assert.deepEqual(insertText("Hallo !", 6, 6, "{{x.y}}"), { text: "Hallo {{x.y}}!", caret: 13 });
  assert.deepEqual(insertText("Hallo Welt", 6, 10, "{{x.y}}"), { text: "Hallo {{x.y}}", caret: 13 });
  // A cursor beyond the text writes at its end.
  assert.deepEqual(insertText("Hi", 9, 9, "!"), { text: "Hi!", caret: 3 });
});

test("a draft may be incomplete; publishing wants a step with destination, text and known placeholders", () => {
  assert.deepEqual(draftProblems(draft([]), false), []);
  assert.deepEqual(draftProblems(draft([]), true), [{ field: "steps", code: "required" }]);
  assert.deepEqual(draftProblems(draft([send(STEP_A)]), false), []);
  assert.deepEqual(draftProblems(draft([send(STEP_A)]), true), [
    { field: "steps[0].text", code: "required" },
    { field: "steps[0].to", code: "required" },
  ]);
  const complete = draft([send(STEP_A, { kind: "run_channel" }, "Hallo {{trigger.member}}")]);
  assert.deepEqual(draftProblems(complete, true), []);
  // A placeholder that names no variable, at the step that holds it.
  const unknown = draft([
    send(STEP_A, { kind: "run_channel" }, "ok"),
    send(STEP_B, { kind: "run_channel" }, "{{x.y}}"),
  ]);
  assert.deepEqual(draftProblems(unknown, true), [{ field: "steps[1].text", code: "invalid" }]);
  assert.deepEqual(draftProblems(unknown, false), []);
});

test("each destination needs its own field, and a variable one that holds a member or a channel", () => {
  const steps = [
    send(STEP_A, { kind: "channel" }, "a"),
    send(STEP_B, { kind: "member" }, "b"),
    send("00000000-0000-4000-8000-00000000000c", { kind: "variable", variable: "workflow.name" }, "c"),
    send("00000000-0000-4000-8000-00000000000d", { kind: "variable" }, "d"),
  ];
  assert.deepEqual(draftProblems(draft(steps), true), [
    { field: "steps[0].to.conversationId", code: "required" },
    { field: "steps[1].to.memberId", code: "required" },
    { field: "steps[2].to.variable", code: "invalid" },
    { field: "steps[3].to.variable", code: "required" },
  ]);
  const named = [
    send(STEP_A, { kind: "channel", conversationId: CHANNEL }, "a"),
    send(STEP_B, { kind: "member", memberId: MEMBER }, "b"),
    send("00000000-0000-4000-8000-00000000000c", { kind: "variable", variable: "trigger.member" }, "c"),
    send("00000000-0000-4000-8000-00000000000d", { kind: "variable", variable: "trigger.channel" }, "d"),
  ];
  assert.deepEqual(draftProblems(draft(named), true), []);
});

test("every save checks name, emoji, description and the length of a text, counted as the server counts", () => {
  assert.deepEqual(draftProblems(draft([], { name: "  " }), false), [{ field: "name", code: "required" }]);
  assert.deepEqual(draftProblems(draft([], { name: "x".repeat(81) }), false), [{ field: "name", code: "too_long" }]);
  // Characters, not units: 80 emoji are 160 units and still fit.
  assert.deepEqual(draftProblems(draft([], { name: "😀".repeat(80) }), false), []);
  assert.deepEqual(draftProblems(draft([], { emoji: "ab" }), false), [{ field: "emoji", code: "invalid" }]);
  assert.deepEqual(draftProblems(draft([], { emoji: " 👋 " }), false), []);
  assert.deepEqual(draftProblems(draft([], { description: "x".repeat(1001) }), false), [
    { field: "description", code: "too_long" },
  ]);
  // Whitespace at the end does not count, as on the server.
  assert.deepEqual(draftProblems(draft([], { description: `${"x".repeat(1000)}\n\n  ` }), false), []);
  const long = draft([send(STEP_A, { kind: "run_channel" }, "x".repeat(10001))]);
  assert.deepEqual(draftProblems(long, false), [{ field: "steps[0].text", code: "too_long" }]);
  const many = draft(Array.from({ length: 51 }, (_, index) => send(`id-${index}`)));
  assert.deepEqual(draftProblems(many, false), [{ field: "steps", code: "too_long" }]);
});

test("problems are found by their field and below a step; the input's own come before the server's", () => {
  const problems = [
    { field: "steps[1].to.memberId", code: "required" },
    { field: "name", code: "too_long" },
  ];
  assert.equal(problemAt(problems, "name"), "too_long");
  assert.equal(problemAt(problems, "emoji"), null);
  assert.equal(hasProblemUnder(problems, "steps[1]"), true);
  assert.equal(hasProblemUnder(problems, "steps[1].to"), true);
  assert.equal(hasProblemUnder(problems, "steps[0]"), false);
  // `steps[1]` is not `steps[10]`.
  assert.equal(hasProblemUnder([{ field: "steps[10].text", code: "required" }], "steps[1]"), false);
  const merged = mergeProblems(
    [{ field: "name", code: "required" }],
    [
      { field: "name", code: "invalid" },
      { field: "steps[0].text", code: "invalid" },
    ],
  );
  assert.deepEqual(merged, [
    { field: "name", code: "required" },
    { field: "steps[0].text", code: "invalid" },
  ]);
});

test("the draft keeps trigger and steps of the record, and the update sends the whole record", () => {
  const steps = [send(STEP_A, { kind: "run_channel" }, "Hi")];
  const workflow = {
    name: "Gruß",
    emoji: "👋",
    description: "Sagt Hallo",
    timeZone: "Europe/Berlin",
    trigger: MANUAL,
    steps,
    mentionChannel: true,
  };
  const form = workflowDraft(workflow);
  assert.equal(form.steps, steps);
  assert.equal(form.trigger, MANUAL);
  assert.deepEqual(workflowUpdate({ ...form, name: "  Gruß  ", emoji: " 👋" }), {
    name: "Gruß",
    emoji: "👋",
    description: "Sagt Hallo",
    timeZone: "Europe/Berlin",
    trigger: MANUAL,
    steps,
    mentionChannel: true,
  });
});

test("a new step, and moving a step without changing the list it came from", () => {
  assert.deepEqual(newStep("send_message", STEP_A), {
    id: STEP_A,
    type: "send_message",
    to: { kind: "run_channel" },
    text: "",
  });
  const list = ["a", "b", "c"];
  assert.deepEqual(moveItem(list, 0, 1), ["b", "a", "c"]);
  assert.deepEqual(moveItem(list, 2, 1), ["a", "c", "b"]);
  // Beyond the ends nothing moves.
  assert.deepEqual(moveItem(list, 0, -1), list);
  assert.deepEqual(moveItem(list, 2, 3), list);
  assert.deepEqual(list, ["a", "b", "c"]);
});

test("another destination keeps nothing of the one before; by variable it proposes whoever started the run", () => {
  const channel = { kind: "channel", conversationId: CHANNEL };
  assert.equal(destinationOf("channel", channel), channel);
  assert.deepEqual(destinationOf("member", channel), { kind: "member" });
  assert.deepEqual(destinationOf("variable", channel), { kind: "variable", variable: "trigger.member" });
  assert.deepEqual(destinationOf("run_channel", undefined), { kind: "run_channel" });
});

const TEXTS = {
  webRequest: { to: ({ host }) => `Web-Request an ${host}`, nowhere: "Web-Request senden" },
  sendMessage: {
    runChannel: "Nachricht in diesen Channel",
    thread: "Antwort im Thread",
    channel: ({ name }) => `Nachricht an #${name}`,
    someChannel: "Nachricht an einen Channel",
    member: ({ name }) => `Direktnachricht an ${name}`,
    someMember: "Direktnachricht",
    variable: ({ label }) => `Direktnachricht an ${label}`,
    channelVariable: ({ label }) => `Nachricht an den Channel ${label}`,
    nowhere: "Nachricht senden",
  },
  sendButtons: {
    runChannel: "Buttons in diesen Channel",
    channel: ({ name }) => `Buttons an #${name}`,
    someChannel: "Buttons an einen Channel",
    member: ({ name }) => `Buttons an ${name}`,
    someMember: "Buttons als Direktnachricht",
    variable: ({ label }) => `Buttons an ${label}`,
    channelVariable: ({ label }) => `Buttons an den Channel ${label}`,
    nowhere: "Buttons senden",
  },
  form: {
    runChannel: "Formular in diesen Channel",
    channel: ({ name }) => `Formular an #${name}`,
    someChannel: "Formular an einen Channel",
    member: ({ name }) => `Formular an ${name}`,
    someMember: "Formular als Direktnachricht",
    variable: ({ label }) => `Formular an ${label}`,
    channelVariable: ({ label }) => `Formular an den Channel ${label}`,
    nowhere: "Formular senden",
  },
  formStart: ({ title }) => `Beim Start: ${title}`,
  formStartUntitled: "Beim Start ein Formular",
  other: {
    delay: {
      minutes: ({ amount }) => `${amount} minutes warten`,
      hours: ({ amount }) => `${amount} hours warten`,
      days: ({ amount }) => `${amount} days warten`,
    },
    delayUnset: "Warten",
    condition: ({ count }) => `Nur weiter bei ${count}`,
    reaction: ({ emoji }) => `Mit ${emoji} reagieren`,
    reactionUnset: "Reagieren",
    add: ({ member, channel }) => `${member} zu ${channel}`,
    someMember: "jemand",
    runChannel: "diesem Channel",
    channel: ({ name }) => `#${name}`,
    someChannel: "einem Channel",
  },
  unknownStep: { plain: "Unbekannter Schritt", typed: ({ type }) => `Schritt der Art ${type}` },
  variables: { "trigger.member": "wer den Lauf startet", "trigger.channel": "der Channel des Laufs" },
  stepVariables: {
    button: ({ key }) => `der Button aus ${key}`,
    member: ({ key }) => `wer in ${key} wählte`,
    output: ({ key, name }) => `Antwort ${name} aus ${key}`,
    answer: ({ key, label }) => `${label} aus ${key}`,
    filler: ({ key }) => `wer ${key} ausfüllte`,
  },
};
const NAMES = {
  channel: (id) => (id === CHANNEL ? "general" : null),
  member: (id) => (id === MEMBER ? "Ben" : null),
};

test("a step's summary names its destination in one line, as far as the names are known", () => {
  const summary = (to) => stepSummary(send(STEP_A, to, "x"), TEXTS, NAMES);
  assert.equal(summary(undefined), "Nachricht senden");
  assert.equal(summary({ kind: "run_channel" }), "Nachricht in diesen Channel");
  assert.equal(summary({ kind: "thread" }), "Antwort im Thread");
  assert.equal(summary({ kind: "channel", conversationId: CHANNEL }), "Nachricht an #general");
  assert.equal(summary({ kind: "channel", conversationId: MEMBER }), "Nachricht an einen Channel");
  assert.equal(summary({ kind: "channel" }), "Nachricht an einen Channel");
  assert.equal(summary({ kind: "member", memberId: MEMBER }), "Direktnachricht an Ben");
  assert.equal(summary({ kind: "member" }), "Direktnachricht");
  assert.equal(summary({ kind: "variable", variable: "trigger.member" }), "Direktnachricht an wer den Lauf startet");
  // A variable the catalog does not know shows by its name.
  assert.equal(summary({ kind: "variable", variable: "steps.form.who" }), "Direktnachricht an steps.form.who");
});

test("a kind of trigger or step only a newer version knows breaks nothing and keeps the workflow out of the editor", () => {
  const loop = { id: STEP_B, type: "loop", steps: [send(STEP_A, undefined, "x")] };
  const manual = { kind: "manual" };
  const known = send(STEP_A, { kind: "run_channel" }, "x");
  const branch = {
    id: STEP_A,
    type: "branch",
    branches: [{ name: "A", conditions: [], steps: [loop] }],
    otherwise: [],
  };
  assert.equal(knowsWorkflow({ trigger: manual, steps: [known] }), true);
  assert.equal(knowsWorkflow({ trigger: { kind: "form_submitted" }, steps: [known] }), false);
  assert.equal(knowsWorkflow({ trigger: manual, steps: [known, loop] }), false);
  assert.equal(knowsWorkflow({ trigger: manual, steps: [branch] }), false);
  // The list, the channels and the history still show it.
  assert.deepEqual(innerLists(loop), []);
  assert.deepEqual(hostsCalled([known, loop]), []);
  assert.equal(locateStep([known, loop], STEP_B).position, 2);
  assert.equal(stepSummary(loop, TEXTS, NAMES, manual, [known, loop]), "Schritt der Art loop");
  // Also the steps behind it, whose variables are looked up among everything before them.
  const direct = send(STEP_A, { kind: "variable", variable: "trigger.member" }, "x");
  assert.equal(stepSummary(direct, TEXTS, NAMES, manual, [loop, direct]), "Direktnachricht an wer den Lauf startet");
  assert.deepEqual(variablesAt(manual, [loop, direct], STEP_A), variablesAt(manual, [direct], STEP_A));
  assert.equal(proposedKey([loop]), "choice");
  const elsewhere = send(STEP_A, { kind: "everywhere" }, "x");
  assert.equal(
    stepSummary(elsewhere, TEXTS, NAMES, manual, [elsewhere]),
    stepSummary(send(STEP_A, undefined, "x"), TEXTS, NAMES, manual, []),
  );
});

test("the state of a workflow and why it does not run", () => {
  assert.deepEqual(workflowStatus({ state: "draft", inactiveReason: "draft" }), { badge: "draft", reason: null });
  // A draft whose bot is gone could not run even published: it says why.
  assert.deepEqual(workflowStatus({ state: "draft", inactiveReason: "bot_gone" }), {
    badge: "draft",
    reason: "bot_gone",
  });
  // So does one a newer version saved: nothing about it can be changed here.
  assert.deepEqual(workflowStatus({ state: "draft", inactiveReason: "newer_version" }), {
    badge: "draft",
    reason: "newer_version",
  });
  assert.deepEqual(workflowStatus({ state: "published", inactiveReason: "newer_version" }), {
    badge: "inactive",
    reason: "newer_version",
  });
  assert.deepEqual(workflowStatus({ state: "published", inactiveReason: null }), { badge: "published", reason: null });
  assert.deepEqual(workflowStatus({ state: "published", inactiveReason: "bot_gone" }), {
    badge: "inactive",
    reason: "bot_gone",
  });
  assert.deepEqual(workflowStatus({ state: "disabled", inactiveReason: "failing" }), {
    badge: "inactive",
    reason: "failing",
  });
  // What a later server adds still shows as not running.
  assert.deepEqual(workflowStatus({ state: "disabled", inactiveReason: "sleeping" }), {
    badge: "inactive",
    reason: "unknown",
  });
  assert.deepEqual(workflowStatus({ state: "paused", inactiveReason: null }), { badge: "inactive", reason: "unknown" });
  assert.equal(reasonOf(null), null);
  assert.equal(reasonOf("archived"), "archived");
  assert.equal(reasonOf("later"), "unknown");
});

test("runs: known states, the reason of a failure, and whether one can be cancelled", () => {
  assert.equal(runState("succeeded"), "succeeded");
  assert.equal(runState("paused"), null);
  assert.equal(runState("expired"), "expired");
  assert.equal(runState("stopped"), "stopped");
  assert.equal(runFailure("message_gone"), "message_gone");
  assert.equal(runFailure(null), null);
  assert.equal(runFailure("recipient_gone"), "recipient_gone");
  assert.equal(runFailure("limit_exceeded"), "limit_exceeded");
  assert.equal(runFailure("posting_restricted"), "posting_restricted");
  assert.equal(runFailure("timeout"), "error");
  assert.equal(runOpen({ endedAt: null }), true);
  // A stop request to a run that ended meanwhile returns it as it ended.
  assert.equal(cancellationOutcome({ state: "cancelled" }), "cancelled");
  assert.equal(cancellationOutcome({ state: "succeeded" }), "ended");
  assert.equal(cancellationOutcome({ state: "failed" }), "ended");
  assert.equal(runOpen({ endedAt: "2026-12-15T10:00:00Z" }), false);
});

test("everybody in a channel sees its workflows; whoever manages them switches them on where they may add others", () => {
  const joined = { kind: "public", membership: { lastReadSeq: 0 }, archivedAt: null };
  assert.deepEqual(channelWorkflowRights(standing("member", {}), joined), {
    see: true,
    manage: false,
    activate: false,
  });
  assert.deepEqual(channelWorkflowRights(standing("member", { membersMayManageBots: true }), joined), {
    see: true,
    manage: true,
    activate: true,
  });
  assert.deepEqual(channelWorkflowRights(standing("owner", {}), { ...joined, archivedAt: "2026-12-01T00:00:00Z" }), {
    see: true,
    manage: true,
    activate: false,
  });
  // Where only certain people may post, only they switch one on.
  const reads = { ...joined, membership: { lastReadSeq: 0, canPost: false } };
  assert.deepEqual(channelWorkflowRights(standing("member", { membersMayManageBots: true }), reads), {
    see: true,
    manage: true,
    activate: false,
  });
  // Not in the channel, and a direct message, show nothing.
  assert.deepEqual(channelWorkflowRights(standing("owner", {}), { ...joined, membership: null }), {
    see: false,
    manage: false,
    activate: false,
  });
  // A guest in the channel sees none of it: what the Space has built is closed to guests (3.3).
  assert.deepEqual(channelWorkflowRights(standing("guest", { membersMayManageBots: true }), joined), {
    see: false,
    manage: false,
    activate: false,
  });
  assert.deepEqual(channelWorkflowRights(standing("owner", {}), { ...joined, kind: "dm" }), {
    see: false,
    manage: false,
    activate: false,
  });
});

// A channel of the person's own list.
const listed = (id, name, extra = {}) => ({
  id,
  name,
  kind: "public",
  membership: { lastReadSeq: 0 },
  archivedAt: null,
  ...extra,
});

test("the editor offers the person's own channels that take a workflow, by name", () => {
  const offered = activatableChannels(
    [
      listed("1", "zeta"),
      listed("2", "alpha"),
      listed("3", "archived", { archivedAt: "2026-12-01T00:00:00Z" }),
      listed("4", "foreign", { membership: null }),
      listed("5", null, { kind: "dm" }),
      listed("6", "secret", { kind: "private" }),
      listed("7", "already"),
      listed("8", "announcements", { membership: { lastReadSeq: 0, canPost: false } }),
    ],
    new Set(["7"]),
  );
  assert.deepEqual(
    offered.map((entry) => entry.id),
    ["2", "6", "1"],
  );
});

test("a new address is offered where the person may post, and where only the server knows", () => {
  const own = [listed("1", "general"), listed("2", "news", { membership: { lastReadSeq: 0, canPost: false } })];
  assert.deepEqual(
    ["1", "2", "3"].map((id) => offersNewAddress(own, id)),
    [true, false, true],
  );
});

test("a step sends only into channels the person may post in, and keeps the one it names", () => {
  const own = ownChannels([
    listed("1", "zeta"),
    listed("2", "alpha"),
    listed("3", "archived", { archivedAt: "2026-12-01T00:00:00Z" }),
    listed("4", "foreign", { membership: null }),
    listed("5", null, { kind: "dm" }),
    listed("6", "announcements", { membership: { lastReadSeq: 0, canPost: false } }),
  ]);
  assert.deepEqual(
    own.map((entry) => [entry.id, entry.canPost]),
    [
      ["2", true],
      ["6", false],
      ["1", true],
    ],
  );
  const ids = (chosen) => sendableChannels(own, chosen).map((entry) => entry.id);
  assert.deepEqual(ids(undefined), ["2", "1"]);
  assert.deepEqual(ids("6"), ["2", "6", "1"]);
});

test("the composer offers what starts by hand and can be started now", () => {
  const workflows = [
    { id: "a", trigger: MANUAL, startable: true },
    { id: "b", trigger: MANUAL, startable: false },
    { id: "c", trigger: { kind: "webhook" }, startable: true },
  ];
  assert.deepEqual(
    startableWorkflows(workflows).map((entry) => entry.id),
    ["a"],
  );
});

test("a new workflow has a name and a bot, an existing one or a new one with its name", () => {
  assert.equal(createDraftChanged(EMPTY_WORKFLOW_CREATE), false);
  assert.equal(createDraftChanged({ ...EMPTY_WORKFLOW_CREATE, name: "x" }), true);
  assert.deepEqual(createProblems(EMPTY_WORKFLOW_CREATE), { name: "required", botName: "required" });
  assert.deepEqual(createProblems({ name: "Gruß", botId: "bot-1", botName: "" }), { name: null, botName: null });
  assert.deepEqual(createProblems({ name: "x".repeat(81), botId: NEW_BOT, botName: "y".repeat(81) }), {
    name: "too_long",
    botName: "too_long",
  });
  assert.deepEqual(workflowCreateBody({ name: " Gruß ", botId: NEW_BOT, botName: " Greeter " }, "Europe/Berlin"), {
    name: "Gruß",
    timeZone: "Europe/Berlin",
    trigger: MANUAL,
    steps: [],
    mentionChannel: false,
    bot: { name: "Greeter" },
  });
  assert.deepEqual(workflowCreateBody({ name: "Gruß", botId: "bot-1", botName: "ignored" }, "UTC"), {
    name: "Gruß",
    timeZone: "UTC",
    trigger: MANUAL,
    steps: [],
    mentionChannel: false,
    botId: "bot-1",
  });
});

test("the time zone comes from the browser where the server takes its name", () => {
  assert.equal(proposedTimeZone("Europe/Berlin"), "Europe/Berlin");
  assert.equal(proposedTimeZone("America/Argentina/Buenos_Aires"), "America/Argentina/Buenos_Aires");
  assert.equal(proposedTimeZone("Etc/GMT+5"), "Etc/GMT+5");
  assert.equal(proposedTimeZone("UTC"), "UTC");
  assert.equal(proposedTimeZone("local"), "UTC");
  assert.equal(proposedTimeZone(""), "UTC");
});

test("a step's text shows @channel by name and stores it as what it stands for only where the workflow may", () => {
  assert.equal(stepTextField("<@channel> Achtung, {{trigger.member}}"), "@channel Achtung, {{trigger.member}}");
  // An ID the field knows no name for stays as it is and goes out again like that.
  assert.equal(stepTextField(`Hallo <@${MEMBER}>`), `Hallo <@${MEMBER}>`);
  assert.equal(storedStepText("@here Achtung", true), "<@here> Achtung");
  assert.equal(storedStepText("@here Achtung", false), "@here Achtung");
  assert.equal(storedStepText(`Hallo <@${MEMBER}> @channel`, true), `Hallo <@${MEMBER}> <@channel>`);
  // In code everything stays as typed.
  assert.equal(storedStepText("`@channel`", true), "`@channel`");
  // What the field shows is what was typed: the caret stays where it was.
  assert.equal(stepTextField(storedStepText("@channel {{workflow.name}}", true)), "@channel {{workflow.name}}");
});

test('switching "May address everybody" makes the texts of the steps follow', () => {
  const steps = [send(STEP_A, { kind: "run_channel" }, "@channel Hallo"), send(STEP_B, { kind: "run_channel" })];
  const on = withMentionChannel(draft(steps), true);
  assert.equal(on.mentionChannel, true);
  assert.equal(on.steps[0].text, "<@channel> Hallo");
  assert.equal(on.steps[1], steps[1]);
  const off = withMentionChannel(on, false);
  assert.equal(off.mentionChannel, false);
  assert.equal(off.steps[0].text, "@channel Hallo");
});

test("the tree of steps is walked in full, a step before the steps it holds", () => {
  const steps = [send(STEP_A), send(STEP_B)];
  assert.deepEqual(
    allSteps(steps).map((entry) => entry.id),
    [STEP_A, STEP_B],
  );
  assert.deepEqual(allSteps([]), []);
});

test("a workflow switched on in a channel is listed there as it starts, until the channel's answer says more", () => {
  const steps = [
    call(STEP_A, { url: "https://Hooks.Example.com/a", data: [{ key: "m", text: "{{trigger.message.text}}" }] }),
  ];
  const workflow = { id: "w", name: "Gruß", emoji: "👋", description: "", trigger: MANUAL, state: "published", steps };
  assert.deepEqual(channelEntry(workflow), {
    id: "w",
    name: "Gruß",
    emoji: "👋",
    description: "",
    trigger: MANUAL,
    startable: true,
    form: null,
    hosts: ["hooks.example.com"],
    sendsMessageText: true,
  });
  // A form as the first step opens at the start: the entry carries it, as the channel's answer will.
  const fields = [{ key: "topic", label: "Thema", hint: "", type: "text", required: true }];
  const asking = { ...workflow, steps: [{ id: STEP_A, type: "form", key: "ask", title: "Wunsch", intro: "", fields }] };
  assert.deepEqual(channelEntry(asking).form, { title: "Wunsch", intro: "", fields });
  assert.deepEqual(channelEntry({ ...workflow, steps: [] }).hosts, []);
});

test("the composer keeps quiet only about the 404 of a pod that does not know the routes yet", () => {
  const status = (code, httpStatus) =>
    new ApiError({ code, message: "", status: httpStatus, requestId: "r", fields: [] });
  assert.equal(startListProblem(null), null);
  assert.equal(startListProblem(status("not_found", 404)), null);
  const internal = status("internal", 500);
  assert.equal(startListProblem(internal), internal);
  const offline = clientError("network", "offline");
  assert.equal(startListProblem(offline), offline);
});

const POSTED = { kind: "message_posted", keywords: ["outage"], includeReplies: false };
const REACTED = { kind: "reaction_added", emoji: "🎫" };
const JOINED = { kind: "member_joined" };
const WEEKLY = { kind: "schedule", repeat: "weekly", time: "09:00", weekdays: ["monday"] };

const HOOKED = {
  kind: "webhook",
  variables: [
    { key: "who", type: "member_email", required: true },
    { key: "boss", type: "member", required: false },
    { key: "room", type: "channel", required: false },
    { key: "note", type: "text", required: false },
  ],
};

test("each trigger provides its own variables, and only one with a message takes a reply in its thread", () => {
  const names = (trigger) => variablesAt(trigger, [send(STEP_A)], STEP_A).map((variable) => variable.name);
  assert.deepEqual(names(POSTED), [
    "trigger.member",
    "trigger.message.text",
    "trigger.message.link",
    "trigger.channel",
    "trigger.time",
    "workflow.name",
  ]);
  assert.deepEqual(names(REACTED), [
    "trigger.member",
    "trigger.emoji",
    "trigger.message.author",
    "trigger.message.text",
    "trigger.message.link",
    "trigger.channel",
    "trigger.time",
    "workflow.name",
  ]);
  assert.deepEqual(names(JOINED), ["trigger.member", "trigger.channel", "trigger.time", "workflow.name"]);
  // Whoever wrote a message reacted to is a member, and so a direct message can go to them.
  assert.ok(
    variablesAt(REACTED, [], STEP_A).some(
      (variable) => variable.name === "trigger.message.author" && variable.type === "member",
    ),
  );
  assert.deepEqual(
    [MANUAL, POSTED, REACTED, JOINED].map((trigger) => hasMessage(trigger.kind)),
    [false, true, true, false],
  );

  const reply = (trigger) => draft([send(STEP_A, { kind: "thread" }, "Siehe Runbook")], { trigger });
  assert.deepEqual(draftProblems(reply(POSTED), true), []);
  assert.deepEqual(draftProblems(reply(REACTED), true), []);
  assert.deepEqual(draftProblems(reply(JOINED), true), [{ field: "steps[0].to.kind", code: "invalid" }]);
  assert.deepEqual(draftProblems(reply(MANUAL), true), [{ field: "steps[0].to.kind", code: "invalid" }]);
  // A draft may keep it: the kind of the trigger changes only while it is one.
  assert.deepEqual(draftProblems(reply(MANUAL), false), []);
  const quote = draft([send(STEP_A, { kind: "run_channel" }, "{{trigger.message.text}}")], { trigger: JOINED });
  assert.deepEqual(draftProblems(quote, true), [{ field: "steps[0].text", code: "invalid" }]);
});

test("a trigger takes its keywords or its emoji; a draft may leave them out, publishing asks for them", () => {
  const step = [send(STEP_A, { kind: "run_channel" }, "Hallo")];
  const problems = (trigger, complete) => draftProblems(draft(step, { trigger }), complete);
  assert.deepEqual(problems(POSTED, true), []);
  const none = { ...POSTED, keywords: [] };
  assert.deepEqual(problems(none, false), []);
  assert.deepEqual(problems(none, true), [{ field: "trigger.keywords", code: "required" }]);
  const empty = { ...POSTED, keywords: ["outage", "  "] };
  assert.deepEqual(problems(empty, false), []);
  assert.deepEqual(problems(empty, true), [{ field: "trigger.keywords[1]", code: "required" }]);
  // Counted in characters as the server counts them, without the space around a keyword.
  const long = { ...POSTED, keywords: [` ${"ü".repeat(50)} `, "x".repeat(51)] };
  assert.deepEqual(problems(long, false), [{ field: "trigger.keywords[1]", code: "too_long" }]);
  const many = { ...POSTED, keywords: Array.from({ length: 11 }, (_, index) => `w${index}`) };
  assert.deepEqual(problems(many, false), [{ field: "trigger.keywords", code: "too_long" }]);

  assert.deepEqual(problems(REACTED, true), []);
  assert.deepEqual(problems({ ...REACTED, emoji: "👍🏽" }, true), []);
  assert.deepEqual(problems({ ...REACTED, emoji: "" }, false), []);
  assert.deepEqual(problems({ ...REACTED, emoji: "" }, true), [{ field: "trigger.emoji", code: "required" }]);
  assert.deepEqual(problems({ ...REACTED, emoji: "ticket" }, false), [{ field: "trigger.emoji", code: "invalid" }]);
  assert.deepEqual(problems(JOINED, true), []);
});

test("another kind of trigger starts without what the one before took", () => {
  assert.deepEqual(newTrigger("manual"), { kind: "manual" });
  assert.deepEqual(newTrigger("message_posted"), { kind: "message_posted", keywords: [], includeReplies: false });
  assert.deepEqual(newTrigger("reaction_added"), { kind: "reaction_added", emoji: "" });
  assert.deepEqual(newTrigger("member_joined"), { kind: "member_joined" });
  assert.deepEqual(newTrigger("webhook"), { kind: "webhook", variables: [] });
  assert.deepEqual(newTriggerVariable(), { key: "", type: "text", required: false });
  assert.deepEqual(newTrigger("schedule"), { kind: "schedule", repeat: "weekly", time: "09:00", weekdays: ["monday"] });
});

const VARIABLE_TEXTS = {
  trigger: {
    member: "wer den Lauf startet",
    channel: "der Channel",
    time: "der Start des Laufs",
    message: { author: "wer schrieb", text: "der Text", link: "der Link" },
    emoji: "das Emoji",
  },
  workflow: { name: "der Name" },
};

test("whoever `trigger.member` is depends on the trigger", () => {
  const labels = VARIABLE_TEXTS;
  const members = { reaction_added: "wer reagiert hat", member_joined: "wer dazukommt" };
  const times = { schedule: "wann der Lauf geplant war" };
  const data = ({ key }) => `„${key}“ aus dem Aufruf`;
  assert.equal(variableLabels(MANUAL, labels, members, times, data)["trigger.member"], "wer den Lauf startet");
  assert.equal(variableLabels(REACTED, labels, members, times, data)["trigger.member"], "wer reagiert hat");
  assert.equal(variableLabels(JOINED, labels, members, times, data)["trigger.channel"], "der Channel");
  // `trigger.time` of a schedule is the time the run was planned for.
  assert.equal(variableLabels(WEEKLY, labels, members, times, data)["trigger.time"], "wann der Lauf geplant war");
  assert.equal(variableLabels(MANUAL, labels, members, times, data)["trigger.time"], "der Start des Laufs");
  assert.equal(variableLabels(MANUAL, labels, members, times, data)["trigger.message.author"], "wer schrieb");
  // A variable a call hands over goes by its key.
  const hooked = variableLabels(HOOKED, labels, members, times, data);
  assert.equal(hooked["trigger.data.who"], "„who“ aus dem Aufruf");
  assert.equal(hooked["trigger.data.room"], "„room“ aus dem Aufruf");
  assert.equal(hooked["trigger.data.manual"], undefined);
});

test("a webhook provides the variables it declares, by their keys and as what they are in a step", () => {
  const variables = variablesAt(HOOKED, [send(STEP_A)], STEP_A);
  assert.deepEqual(variables, [
    { name: "trigger.channel", type: "channel" },
    { name: "trigger.time", type: "time" },
    { name: "workflow.name", type: "text" },
    { name: "trigger.data.who", type: "member" },
    { name: "trigger.data.boss", type: "member" },
    { name: "trigger.data.room", type: "channel" },
    { name: "trigger.data.note", type: "text" },
  ]);
  assert.equal(DATA_VARIABLE, "trigger.data.");
  assert.deepEqual(["text", "member", "member_email", "channel"].map(dataVariableType), [
    "text",
    "member",
    "member",
    "channel",
  ]);
  // Nobody starts a run by calling an address: no `trigger.member`, and no thread to reply in.
  assert.equal(hasMessage("webhook"), false);
  const step = (to, text) => draft([send(STEP_A, to, text)], { trigger: HOOKED });
  assert.deepEqual(draftProblems(step({ kind: "run_channel" }, "{{trigger.member}}"), true), [
    { field: "steps[0].text", code: "invalid" },
  ]);
  assert.deepEqual(
    draftProblems(step({ kind: "variable", variable: "trigger.data.who" }, "{{trigger.data.note}}"), true),
    [],
  );
  assert.deepEqual(draftProblems(step({ kind: "variable", variable: "trigger.data.boss" }, "Hallo"), true), []);
  // A message goes into a channel a variable holds; a text holds neither a member nor a channel.
  assert.deepEqual(draftProblems(step({ kind: "variable", variable: "trigger.data.room" }, "Hallo"), true), []);
  assert.deepEqual(draftProblems(step({ kind: "variable", variable: "trigger.data.note" }, "Hallo"), true), [
    { field: "steps[0].to.variable", code: "invalid" },
  ]);
  // A variable without a key yet is none, and a key twice is one variable.
  const unnamed = {
    ...HOOKED,
    variables: [{ key: "", type: "member", required: false }, ...HOOKED.variables.slice(0, 1), HOOKED.variables[0]],
  };
  assert.deepEqual(
    variablesAt(unnamed, [], STEP_A).map((variable) => variable.name),
    ["trigger.channel", "trigger.time", "workflow.name", "trigger.data.who"],
  );
});

test("a webhook takes up to 20 variables, each with a key of its own; a draft may leave a key empty", () => {
  const step = [send(STEP_A, { kind: "run_channel" }, "Hallo")];
  const problems = (variables, complete) =>
    draftProblems(draft(step, { trigger: { kind: "webhook", variables } }), complete);
  const variable = (key, type = "text") => ({ key, type, required: false });
  assert.deepEqual(problems([], true), []);
  assert.deepEqual(problems(HOOKED.variables, true), []);
  assert.deepEqual(problems([variable("")], false), []);
  assert.deepEqual(problems([variable("")], true), [{ field: "trigger.variables[0].key", code: "required" }]);
  assert.deepEqual(problems([variable("a".repeat(32)), variable("b".repeat(33))], false), [
    { field: "trigger.variables[1].key", code: "too_long" },
  ]);
  for (const key of ["Who", "1st", "_who", "who-else", "wer ist", "ü"]) {
    assert.deepEqual(problems([variable(key)], false), [{ field: "trigger.variables[0].key", code: "invalid" }], key);
  }
  assert.deepEqual(problems([variable("who"), variable("who", "member")], false), [
    { field: "trigger.variables[1].key", code: "invalid" },
  ]);
  const many = Array.from({ length: 21 }, (_, index) => variable(`v${index}`));
  assert.deepEqual(problems(many.slice(0, 20), true), []);
  assert.deepEqual(problems(many, false), [{ field: "trigger.variables", code: "too_long" }]);
});

test("the example call hands over each declared variable with an example of its type", () => {
  const samples = { text: "Hallo", member: "ID eines Mitglieds", member_email: "name@example.com", channel: "ID" };
  assert.deepEqual(hookCallExample(HOOKED, samples), {
    who: "name@example.com",
    boss: "ID eines Mitglieds",
    room: "ID",
    note: "Hallo",
  });
  assert.deepEqual(hookCallExample({ kind: "webhook", variables: [] }, samples), {});
  assert.deepEqual(hookCallExample({ kind: "webhook", variables: [newTriggerVariable()] }, samples), {});
  assert.deepEqual(hookCallExample(MANUAL, samples), {});
});

test("a channel's list says what starts a workflow, with its keywords or its emoji", () => {
  const texts = {
    message_posted: ({ keywords }) => `Stichwörter: ${keywords}`,
    reaction_added: ({ emoji }) => `Reaktion ${emoji}`,
    member_joined: "Wer dazukommt",
    webhook: "Wenn ein System die Adresse aufruft",
    schedule: "Zu festen Zeiten",
  };
  assert.equal(
    triggerDetail({ ...POSTED, keywords: ["outage", " ", " Störung "] }, texts),
    "Stichwörter: outage, Störung",
  );
  assert.equal(triggerDetail(REACTED, texts), "Reaktion 🎫");
  assert.equal(triggerDetail(JOINED, texts), "Wer dazukommt");
  assert.equal(triggerDetail(HOOKED, texts), "Wenn ein System die Adresse aufruft");
  assert.equal(triggerDetail(WEEKLY, texts), "Zu festen Zeiten");
  assert.equal(triggerDetail(MANUAL, texts), null);
  // A kind a later server added says nothing; the list names it by its label or as another trigger.
  assert.equal(triggerDetail({ kind: "form_submitted" }, texts), null);
});

test("a schedule provides the channel, the planned time and the name, and nobody who started the run", () => {
  const names = variablesAt(WEEKLY, [send(STEP_A)], STEP_A).map((variable) => variable.name);
  assert.deepEqual(names, ["trigger.channel", "trigger.time", "workflow.name"]);
  assert.equal(hasMessage("schedule"), false);
  const toWhoever = draft([send(STEP_A, { kind: "variable", variable: "trigger.member" }, "Hallo")], {
    trigger: WEEKLY,
  });
  assert.deepEqual(draftProblems(toWhoever, true), [{ field: "steps[0].to.variable", code: "invalid" }]);
  const greeting = draft([send(STEP_A, { kind: "run_channel" }, "Hallo {{trigger.member}}")], { trigger: WEEKLY });
  assert.deepEqual(draftProblems(greeting, true), [{ field: "steps[0].text", code: "invalid" }]);
  const reply = draft([send(STEP_A, { kind: "thread" }, "Hallo")], { trigger: WEEKLY });
  assert.deepEqual(draftProblems(reply, true), [{ field: "steps[0].to.kind", code: "invalid" }]);
  const plans = draft([send(STEP_A, { kind: "run_channel" }, "Pläne für {{trigger.time}} in {{trigger.channel}}?")], {
    trigger: WEEKLY,
  });
  assert.deepEqual(draftProblems(plans, true), []);
  // `trigger.time` is the time the run was planned for.
  const labelled = (trigger) =>
    variableLabels(trigger, VARIABLE_TEXTS, {}, { schedule: "Geplante Zeit" }, String)["trigger.time"];
  assert.equal(labelled(WEEKLY), "Geplante Zeit");
  assert.equal(labelled(MANUAL), "der Start des Laufs");
});

test("a schedule takes a time and the field of its repetition; a draft may leave them out, publishing asks for them", () => {
  const step = [send(STEP_A, { kind: "run_channel" }, "Hallo")];
  const problems = (trigger, complete) => draftProblems(draft(step, { trigger }), complete);
  const once = { kind: "schedule", repeat: "once", time: "23:59", date: "2028-02-29" };
  const daily = { kind: "schedule", repeat: "daily", time: "00:00" };
  const monthly = { kind: "schedule", repeat: "monthly", time: "09:00", dayOfMonth: -1 };
  for (const trigger of [WEEKLY, once, daily, monthly, { ...monthly, dayOfMonth: 31 }]) {
    assert.deepEqual(problems(trigger, true), [], trigger.repeat);
  }
  const bare = { kind: "schedule", repeat: "weekly", time: "", weekdays: [] };
  assert.deepEqual(problems(bare, false), []);
  assert.deepEqual(problems(bare, true), [
    { field: "trigger.time", code: "required" },
    { field: "trigger.weekdays", code: "required" },
  ]);
  assert.deepEqual(problems({ ...once, date: "" }, true), [{ field: "trigger.date", code: "required" }]);
  assert.deepEqual(problems({ kind: "schedule", repeat: "monthly", time: "09:00" }, true), [
    { field: "trigger.dayOfMonth", code: "required" },
  ]);
  for (const time of ["24:00", "9:00", "09:00:00", "09:60"]) {
    assert.deepEqual(problems({ ...daily, time }, false), [{ field: "trigger.time", code: "invalid" }], time);
  }
  assert.deepEqual(problems({ ...once, date: "2027-02-29" }, false), [{ field: "trigger.date", code: "invalid" }]);
  assert.deepEqual(problems({ ...once, date: "29.02.2028" }, false), [{ field: "trigger.date", code: "invalid" }]);
  // As the server reads it: the years before 100 are years too, which publishing refuses as passed.
  assert.deepEqual(problems({ ...once, date: "0099-12-31" }, false), []);
  for (const dayOfMonth of [0, 32, -2]) {
    assert.deepEqual(problems({ ...monthly, dayOfMonth }, false), [{ field: "trigger.dayOfMonth", code: "invalid" }]);
  }
  assert.deepEqual(problems({ ...daily, date: "2028-01-01", weekdays: ["monday"], dayOfMonth: 1 }, false), [
    { field: "trigger.date", code: "not_allowed" },
    { field: "trigger.weekdays", code: "not_allowed" },
    { field: "trigger.dayOfMonth", code: "not_allowed" },
  ]);
  // Empty, another repetition's field is refused all the same, as the server does.
  assert.deepEqual(problems({ ...daily, date: "", weekdays: [] }, false), [
    { field: "trigger.date", code: "not_allowed" },
    { field: "trigger.weekdays", code: "not_allowed" },
  ]);
});

test("another repetition keeps the time and only the field it takes", () => {
  const nine = { kind: "schedule", repeat: "weekly", time: "08:30", weekdays: ["friday"] };
  assert.deepEqual(withRepeat(nine, "weekly"), nine);
  assert.deepEqual(withRepeat(nine, "once"), { kind: "schedule", repeat: "once", time: "08:30", date: "" });
  assert.deepEqual(withRepeat(nine, "daily"), { kind: "schedule", repeat: "daily", time: "08:30" });
  assert.deepEqual(withRepeat(nine, "monthly"), { kind: "schedule", repeat: "monthly", time: "08:30", dayOfMonth: 1 });
  assert.deepEqual(withRepeat(withRepeat(nine, "daily"), "weekly"), { ...nine, weekdays: ["monday"] });
});

test("a schedule says when it runs next, when a once ran, and that a draft runs once published", () => {
  const at = "2027-01-18T08:00:00Z";
  const of = (extra) => ({ trigger: WEEKLY, state: "published", nextRunAt: null, lastScheduledAt: null, ...extra });
  assert.deepEqual(scheduleNote(of({ nextRunAt: at })), { kind: "next", at });
  assert.deepEqual(scheduleNote(of({ state: "draft" })), { kind: "draft" });
  // Switched off or its bot gone: the state of the workflow says why it does not run.
  assert.equal(scheduleNote(of({ state: "disabled", lastScheduledAt: at })), null);
  const once = { kind: "schedule", repeat: "once", time: "09:00", date: "2027-01-18" };
  assert.deepEqual(scheduleNote(of({ trigger: once, lastScheduledAt: at })), { kind: "ran", at });
  // A draft that ran before runs once it is published again, on whatever schedule it has then.
  assert.deepEqual(scheduleNote(of({ trigger: once, state: "draft", lastScheduledAt: at })), { kind: "draft" });
  assert.deepEqual(scheduleNote(of({ trigger: once, nextRunAt: at, lastScheduledAt: at })), { kind: "next", at });
  assert.equal(scheduleNote(of({ trigger: MANUAL, nextRunAt: at })), null);
  // Next to a pod of the previous release the fields are absent.
  assert.deepEqual(scheduleNote({ trigger: WEEKLY, state: "draft" }), { kind: "draft" });
  assert.equal(scheduleNote({ trigger: WEEKLY, state: "published", inactiveReason: null }), null);
  // Published and running, but without a next time: its job gave up, and publishing again plans it anew. Not where
  // the bot is gone, which the workflow says itself.
  assert.deepEqual(scheduleNote(of({ inactiveReason: null })), { kind: "stopped" });
  assert.deepEqual(scheduleNote(of({ trigger: once, inactiveReason: null })), { kind: "stopped" });
  assert.equal(scheduleNote(of({ inactiveReason: "bot_gone" })), null);
  // A web request step where outbound integrations are off: it runs nowhere, and the workflow says so itself.
  assert.equal(scheduleNote(of({ inactiveReason: "integrations_off" })), null);
});

test("the earliest date of a once is today in the workflow's time zone", () => {
  // 23:30 in UTC on the 17th is already the 18th in Berlin and still the 17th in New York.
  const now = new Date("2027-01-17T23:30:00Z");
  assert.equal(todayIn("Europe/Berlin", now), "2027-01-18");
  assert.equal(todayIn("America/New_York", now), "2027-01-17");
  assert.equal(todayIn("Nowhere/Never", now), undefined);
  assert.equal(isDate("2027-02-29"), false);
  assert.equal(isDate("2028-02-29"), true);
});

test("a refused date of a once has passed up to today, is no day, or lies beyond what can be planned", () => {
  assert.equal(dateRefusal("2027-01-17", "2027-01-18"), "passed");
  // Today: its time has passed.
  assert.equal(dateRefusal("2027-01-18", "2027-01-18"), "passed");
  assert.equal(dateRefusal("9999-12-31", "2027-01-18"), "beyond");
  assert.equal(dateRefusal("2027-02-30", "2027-01-18"), "not_a_date");
  assert.equal(dateRefusal("9999-12-31", undefined), "passed");
});

test("whoever started the run may choose only where the trigger has somebody, or while a step names it", () => {
  const at = (trigger, steps = []) => variablesAt(trigger, steps, STEP_A).filter((one) => one.type === "member");
  const schedule = { kind: "schedule", repeat: "daily", time: "09:00" };
  assert.deepEqual(chooserKindsOffered(at(MANUAL), "everyone"), ["everyone", "starter", "members"]);
  assert.deepEqual(chooserKindsOffered(at(schedule), "everyone"), ["everyone", "members"]);
  // A draft switched to a schedule keeps it on offer, so that it can be changed.
  assert.deepEqual(chooserKindsOffered(at(schedule), "starter"), ["everyone", "starter", "members"]);
});

test("a view of workflows loads again shortly after a next run it shows, and often while that run is late", () => {
  const now = Date.parse("2027-01-18T07:59:00Z");
  assert.equal(scheduleRefresh([], now), false);
  assert.equal(scheduleRefresh([null, undefined], now), false);
  // The earliest one, a minute ahead, and five seconds for the job to run.
  assert.equal(scheduleRefresh(["2027-01-25T08:00:00Z", "2027-01-18T08:00:00Z", null], now), 65_000);
  // Late: every half minute until the job moves it on.
  assert.equal(scheduleRefresh(["2027-01-18T07:58:00Z"], now), 30_000);
  // Weeks ahead: at most a day, which a timer can wait.
  assert.equal(scheduleRefresh(["2027-03-01T08:00:00Z"], now), 86_400_000);
});

function buttons(id, extra = {}) {
  return {
    id,
    type: "send_buttons",
    key: "choice",
    to: { kind: "run_channel" },
    text: "Freigeben?",
    buttons: [
      { label: "Approve", style: "primary" },
      { label: "Decline", style: "danger" },
    ],
    choosers: { kind: "everyone" },
    expiresInHours: 168,
    ...extra,
  };
}

test("a step with buttons provides the chosen button and who chose to the steps after it, by its key", () => {
  const steps = [buttons(STEP_A), send(STEP_B, { kind: "run_channel" }, "{{steps.choice.button}}")];
  assert.deepEqual(variablesAt(MANUAL, steps, STEP_B).slice(-2), [
    { name: "steps.choice.button", type: "text" },
    { name: "steps.choice.member", type: "member" },
  ]);
  // Not to itself, and not under a key the server would not take.
  assert.equal(variablesAt(MANUAL, steps, STEP_A).length, 4);
  const odd = [buttons(STEP_A, { key: "Wahl" }), send(STEP_B)];
  assert.equal(variablesAt(MANUAL, odd, STEP_B).length, 4);
  assert.deepEqual(draftProblems(draft(steps), true), []);
});

test("a step with buttons asks in the thread of a trigger's message, and whom the trigger names chooses", () => {
  const problems = (trigger, extra) => draftProblems(draft([buttons(STEP_A, extra)], { trigger }), true);
  const thread = { to: { kind: "thread" } };
  assert.deepEqual(problems(POSTED, thread), []);
  assert.deepEqual(problems(REACTED, thread), []);
  assert.deepEqual(problems(JOINED, thread), [{ field: "steps[0].to.kind", code: "invalid" }]);
  const author = { choosers: { kind: "members", memberIds: [], variables: ["trigger.message.author"] } };
  assert.deepEqual(problems(REACTED, author), []);
  assert.deepEqual(problems(POSTED, author), [{ field: "steps[0].choosers.variables[0]", code: "invalid" }]);
  assert.deepEqual(problems(JOINED, { choosers: { kind: "starter" } }), []);
  assert.deepEqual(problems(REACTED, { ...thread, choosers: { kind: "starter" } }), []);
});

test("a new step with buttons proposes a key no other step has, one button and everybody", () => {
  assert.deepEqual(newStep("send_buttons", STEP_A), {
    id: STEP_A,
    type: "send_buttons",
    key: "choice",
    to: { kind: "run_channel" },
    text: "",
    buttons: [{ label: "", style: "plain" }],
    choosers: { kind: "everyone" },
    expiresInHours: 168,
  });
  assert.equal(newStep("send_buttons", STEP_B, [buttons(STEP_A)]).key, "choice_2");
  assert.equal(proposedKey([buttons(STEP_A), buttons(STEP_B, { key: "choice_2" })]), "choice_3");
  assert.equal(proposedKey([send(STEP_A)]), "choice");
  // A new step is a draft: it saves, and publishing names what it lacks.
  const fresh = newStep("send_buttons", STEP_A);
  assert.deepEqual(draftProblems(draft([fresh]), false), []);
  assert.deepEqual(
    draftProblems(draft([fresh]), true).map((problem) => problem.field),
    ["steps[0].text", "steps[0].buttons[0].label"],
  );
});

test("every save checks the key, the buttons, who may choose and the time; publishing what is missing", () => {
  const fields = (step, complete) => draftProblems(draft([step]), complete).map((p) => `${p.field}:${p.code}`);
  assert.deepEqual(fields(buttons(STEP_A, { key: "Wahl" }), false), ["steps[0].key:invalid"]);
  assert.deepEqual(fields(buttons(STEP_A, { key: "a".repeat(33) }), false), ["steps[0].key:too_long"]);
  assert.deepEqual(fields(buttons(STEP_A, { key: "" }), false), []);
  assert.deepEqual(fields(buttons(STEP_A, { key: "" }), true), ["steps[0].key:required"]);
  const six = Array.from({ length: 6 }, (_, index) => ({ label: `B${index}` }));
  assert.deepEqual(fields(buttons(STEP_A, { buttons: six }), false), ["steps[0].buttons:too_long"]);
  assert.deepEqual(fields(buttons(STEP_A, { buttons: [] }), false), []);
  assert.deepEqual(fields(buttons(STEP_A, { buttons: [] }), true), ["steps[0].buttons:required"]);
  // Labels count in characters after trimming, as the server counts; each once.
  assert.deepEqual(fields(buttons(STEP_A, { buttons: [{ label: ` ${"😀".repeat(40)} ` }] }), false), []);
  assert.deepEqual(fields(buttons(STEP_A, { buttons: [{ label: "x".repeat(41) }] }), false), [
    "steps[0].buttons[0].label:too_long",
  ]);
  assert.deepEqual(fields(buttons(STEP_A, { buttons: [{ label: "Ja" }, { label: " Ja " }] }), false), [
    "steps[0].buttons[1].label:invalid",
  ]);
  assert.deepEqual(fields(buttons(STEP_A, { expiresInHours: 0 }), false), ["steps[0].expiresInHours:invalid"]);
  assert.deepEqual(fields(buttons(STEP_A, { expiresInHours: 721 }), false), ["steps[0].expiresInHours:invalid"]);
  assert.deepEqual(fields(buttons(STEP_A, { expiresInHours: 1 }), false), []);
  assert.deepEqual(fields(buttons(STEP_A, { expiresInHours: undefined }), true), []);
  assert.deepEqual(fields(buttons(STEP_A, { to: undefined, text: undefined }), true), [
    "steps[0].text:required",
    "steps[0].to:required",
  ]);
});

test("who may choose takes only the fields of its kind, at most 20, and only everybody in a direct message", () => {
  const fields = (choosers, complete, extra = {}) =>
    draftProblems(draft([buttons(STEP_A, { choosers, ...extra })]), complete).map((p) => `${p.field}:${p.code}`);
  assert.deepEqual(fields({ kind: "everyone", memberIds: [MEMBER] }, false), [
    "steps[0].choosers.memberIds:not_allowed",
  ]);
  assert.deepEqual(fields({ kind: "starter", variables: ["trigger.member"] }, false), [
    "steps[0].choosers.variables:not_allowed",
  ]);
  assert.deepEqual(fields({ kind: "starter" }, true), []);
  assert.deepEqual(fields({ kind: "members", memberIds: [], variables: [] }, false), []);
  assert.deepEqual(fields({ kind: "members", memberIds: [], variables: [] }, true), [
    "steps[0].choosers.memberIds:required",
  ]);
  const many = Array.from({ length: 21 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
  assert.deepEqual(fields({ kind: "members", memberIds: many }, false), ["steps[0].choosers.memberIds:too_long"]);
  assert.deepEqual(fields({ kind: "members", memberIds: [MEMBER], variables: ["trigger.member"] }, true), []);
  // Only a variable that holds a member and is available at the step names somebody who may choose.
  assert.deepEqual(fields({ kind: "members", variables: ["trigger.channel", "steps.choice.member"] }, true), [
    "steps[0].choosers.variables[0]:invalid",
    "steps[0].choosers.variables[1]:invalid",
  ]);
  const direct = { to: { kind: "member", memberId: MEMBER } };
  assert.deepEqual(fields({ kind: "starter" }, false, direct), ["steps[0].choosers.kind:not_allowed"]);
  assert.deepEqual(fields({ kind: "everyone" }, true, direct), []);
});

test("a key names its variables once: a later step with the same key is wrong", () => {
  const steps = [buttons(STEP_A), buttons(STEP_B)];
  assert.deepEqual(draftProblems(draft(steps), false), [{ field: "steps[1].key", code: "invalid" }]);
});

test("a direct message lets the person it goes to choose; another kind of choosers starts empty", () => {
  const step = buttons(STEP_A, { choosers: { kind: "members", memberIds: [MEMBER] } });
  const available = variablesAt(MANUAL, [step], step.id);
  const direct = withDestination(step, { kind: "variable", variable: "trigger.member" }, available);
  assert.deepEqual(direct.choosers, { kind: "everyone" });
  assert.deepEqual(direct.to, { kind: "variable", variable: "trigger.member" });
  assert.equal(withDestination(step, { kind: "channel" }, available).choosers, step.choosers);
  // A variable that holds a channel sends to the channel, where the choosers stay.
  assert.equal(
    withDestination(step, { kind: "variable", variable: "trigger.channel" }, available).choosers,
    step.choosers,
  );
  const message = send(STEP_B);
  assert.deepEqual(withDestination(message, { kind: "member" }, available), { ...message, to: { kind: "member" } });
  assert.deepEqual(choosersOf("members", { kind: "everyone" }), { kind: "members", memberIds: [], variables: [] });
  assert.deepEqual(choosersOf("starter", step.choosers), { kind: "starter" });
  assert.equal(choosersOf("members", step.choosers), step.choosers);
});

test("a step with buttons sums itself up by where it asks; its variables are named by its key", () => {
  assert.equal(stepSummary(buttons(STEP_A), TEXTS, NAMES), "Buttons in diesen Channel");
  assert.equal(
    stepSummary(buttons(STEP_A, { to: { kind: "channel", conversationId: CHANNEL } }), TEXTS, NAMES),
    "Buttons an #general",
  );
  assert.equal(
    stepSummary(send(STEP_B, { kind: "variable", variable: "steps.choice.member" }), TEXTS, NAMES),
    "Direktnachricht an wer in choice wählte",
  );
  assert.deepEqual(stepVariable("steps.choice.button"), { key: "choice", field: "button" });
  assert.equal(stepVariable("trigger.member"), null);
  assert.equal(variableLabel("steps.choice.button", {}, TEXTS.stepVariables), "der Button aus choice");
  assert.equal(variableLabel("steps.choice.other", {}, TEXTS.stepVariables), "steps.choice.other");
  assert.equal(variableLabel("steps.choice.button", {}), "steps.choice.button");
});

function ask(id, extra = {}) {
  return {
    id,
    type: "form",
    key: "ask",
    title: "Wunsch",
    intro: "",
    fields: [
      { key: "topic", label: "Thema", hint: "", type: "text", required: true },
      { key: "who", label: "Wer", hint: "", type: "member", required: false },
      { key: "room", label: "Raum", hint: "", type: "channel", required: false },
    ],
    to: { kind: "run_channel" },
    choosers: { kind: "everyone" },
    expiresInHours: 168,
    ...extra,
  };
}

test("a new form asks for one text and is sent to the run's channel unless it opens at the start", () => {
  const step = newStep("form", STEP_A);
  assert.equal(step.type, "form");
  assert.equal(step.key, "form");
  assert.deepEqual(step.fields, [{ key: "answer", label: "", hint: "", type: "text", required: false }]);
  assert.deepEqual(step.to, { kind: "run_channel" });
  assert.equal(newStep("form", STEP_B, [step]).key, "form_2");
});

test("a form provides each answer by the type of its field, and who filled it in, to the steps after it", () => {
  const steps = [ask(STEP_A), send(STEP_B, { kind: "run_channel" }, "{{steps.ask.topic}}")];
  assert.deepEqual(variablesAt(MANUAL, steps, STEP_B).slice(-4), [
    { name: "steps.ask.topic", type: "text", field: { type: "text", label: "Thema" } },
    { name: "steps.ask.who", type: "member", field: { type: "member", label: "Wer" } },
    { name: "steps.ask.room", type: "channel", field: { type: "channel", label: "Raum" } },
    { name: "steps.ask.member", type: "member" },
  ]);
  assert.deepEqual(draftProblems(draft(steps), true), []);
  // An answer goes only to the steps after the form.
  assert.deepEqual(
    variablesAt(MANUAL, steps, STEP_A).filter((known) => known.name.startsWith("steps.")),
    [],
  );
  // A draft that repeats a key names each variable once, as the first field gives it.
  const twice = ask(STEP_A, {
    fields: [
      { key: "topic", label: "Thema", hint: "", type: "text", required: true },
      { key: "topic", label: "Wer", hint: "", type: "member", required: false },
    ],
  });
  assert.deepEqual(variablesAt(MANUAL, [twice, send(STEP_B)], STEP_B).slice(-2), [
    { name: "steps.ask.topic", type: "text", field: { type: "text", label: "Thema" } },
    { name: "steps.ask.member", type: "member" },
  ]);
});

test("a form that opens at the start needs no destination and no choosers; anywhere else it is a message", () => {
  const bare = { to: undefined, choosers: { kind: "members", memberIds: [], variables: [] } };
  assert.deepEqual(draftProblems(draft([ask(STEP_A, bare)]), true), []);
  assert.deepEqual(draftProblems(draft([send(STEP_B, { kind: "run_channel" }, "x"), ask(STEP_A, bare)]), true), [
    { field: "steps[1].to", code: "required" },
    { field: "steps[1].choosers.memberIds", code: "required" },
  ]);
});

test("a form first in a workflow that starts by itself is a message, also in the thread of the trigger's message", () => {
  const problems = (trigger, steps) => draftProblems(draft(steps, { trigger }), true);
  const thread = ask(STEP_A, { to: { kind: "thread" } });
  assert.deepEqual(problems(POSTED, [thread]), []);
  assert.deepEqual(problems(REACTED, [thread]), []);
  assert.deepEqual(problems(JOINED, [thread]), [{ field: "steps[0].to.kind", code: "invalid" }]);
  assert.deepEqual(problems(MANUAL, [send(STEP_B, { kind: "run_channel" }, "x"), thread]), [
    { field: "steps[1].to.kind", code: "invalid" },
  ]);
  assert.deepEqual(problems(POSTED, [ask(STEP_A, { to: undefined })]), [{ field: "steps[0].to", code: "required" }]);
  assert.equal(isStartForm(POSTED, [thread], thread), false);
  assert.deepEqual(problems(REACTED, [ask(STEP_A, { to: { kind: "thread" }, choosers: { kind: "starter" } })]), []);
});

test("a form is checked by its key, title, fields and the label of its button", () => {
  const wrong = ask(STEP_A, {
    key: "Ask",
    title: "",
    fields: [{ key: "member", label: "Wer", hint: "", type: "text", required: false }],
    buttonLabel: "x".repeat(LIMITS.buttonLabelLength + 1),
  });
  assert.deepEqual(draftProblems(draft([wrong]), true), [
    { field: "steps[0].key", code: "invalid" },
    { field: "steps[0].title", code: "required" },
    { field: "steps[0].fields[0].key", code: "invalid" },
    { field: "steps[0].buttonLabel", code: "too_long" },
  ]);
  // A draft keeps what is missing, only not what is wrong.
  assert.deepEqual(draftProblems(draft([ask(STEP_A, { title: "", fields: [] })]), false), []);
});

test("a variable that holds a channel sends to it; only a member's sends a direct message", () => {
  const steps = [ask(STEP_A), buttons(STEP_B)];
  const available = variablesAt(MANUAL, steps, STEP_B);
  assert.equal(sendsDirect({ kind: "variable", variable: "steps.ask.who" }, available), true);
  assert.equal(sendsDirect({ kind: "variable", variable: "steps.ask.room" }, available), false);
  assert.equal(sendsDirect({ kind: "variable", variable: "steps.ask.topic" }, available), false);
  assert.equal(sendsDirect({ kind: "member" }, available), true);
  assert.equal(sendsDirect({ kind: "run_channel" }, available), false);
  const toText = [ask(STEP_A), send(STEP_B, { kind: "variable", variable: "steps.ask.topic" }, "x")];
  assert.deepEqual(draftProblems(draft(toText), true), [{ field: "steps[1].to.variable", code: "invalid" }]);
  const toRoom = [ask(STEP_A), send(STEP_B, { kind: "variable", variable: "steps.ask.room" }, "x")];
  assert.deepEqual(draftProblems(draft(toRoom), true), []);
});

test("a form sums itself up by its title where it opens at the start, otherwise by where it is sent", () => {
  const steps = [ask(STEP_A), ask(STEP_B, { key: "more", to: { kind: "variable", variable: "steps.ask.room" } })];
  assert.equal(stepSummary(steps[0], TEXTS, NAMES, MANUAL, steps), "Beim Start: Wunsch");
  assert.equal(
    stepSummary(ask(STEP_A, { title: " " }), TEXTS, NAMES, MANUAL, [ask(STEP_A, { title: " " })]),
    "Beim Start ein Formular",
  );
  assert.equal(stepSummary(steps[1], TEXTS, NAMES, MANUAL, steps), "Formular an den Channel Raum aus ask");
  assert.equal(stepSummary(steps[0], TEXTS, NAMES), "Formular in diesen Channel");
  assert.equal(variableLabel("steps.ask.topic", {}, TEXTS.stepVariables, false, steps), "Thema aus ask");
  assert.equal(variableLabel("steps.ask.gone", {}, TEXTS.stepVariables, false, steps), "gone aus ask");
  assert.equal(variableLabel("steps.ask.member", {}, TEXTS.stepVariables, false, steps), "wer ask ausfüllte");
});

test("the form a workflow opens at its start is its first step, and only for a start by hand", () => {
  const steps = [ask(STEP_A, { title: "Wunsch", intro: "Bitte" }), send(STEP_B, { kind: "run_channel" }, "x")];
  assert.deepEqual(startFormOf(MANUAL, steps), { title: "Wunsch", intro: "Bitte", fields: steps[0].fields });
  assert.equal(startFormOf(MANUAL, [steps[1], steps[0]]), null);
  assert.equal(startFormOf(MANUAL, []), null);
  assert.equal(startFormOf({ kind: "schedule" }, steps), null);
});

function call(id, fields = {}) {
  return { id, type: "web_request", key: "", url: "", data: [], outputs: [], ...fields };
}

const STEP_C = "00000000-0000-4000-8000-00000000000c";

test("a web request step provides its outputs as text to the steps after it, once it has a key", () => {
  const steps = [call(STEP_A, { key: "ticket", outputs: ["id", " ", "title"] }), send(STEP_B), call(STEP_C)];
  const names = (id) => variablesAt(MANUAL, steps, id).map((variable) => `${variable.name}:${variable.type}`);
  assert.equal(names(STEP_A).includes("steps.ticket.id:text"), false);
  assert.deepEqual(names(STEP_B).slice(-2), ["steps.ticket.id:text", "steps.ticket.title:text"]);
  assert.deepEqual(names(STEP_C).slice(-2), ["steps.ticket.id:text", "steps.ticket.title:text"]);
  const keyless = [call(STEP_A, { outputs: ["id"] }), send(STEP_B)];
  assert.equal(variablesAt(MANUAL, keyless, STEP_B).length, 4);
  assert.deepEqual(newStep("web_request", STEP_A), call(STEP_A, { key: "request" }));
  const taken = [call(STEP_A, { key: "request" }), call(STEP_B, { key: "request_2" })];
  assert.equal(newStep("web_request", STEP_C, taken).key, "request_3");
  assert.equal(newStep("web_request", STEP_C, [call(STEP_A, { key: "request_2" })]).key, "request");
});

test("a draft web request may be incomplete; what it has is in shape, as the server checks it", () => {
  const problems = (step, complete, more = []) =>
    draftProblems(draft([step, ...more]), complete).map((problem) => `${problem.field}: ${problem.code}`);
  assert.deepEqual(problems(call(STEP_A), false), []);
  assert.deepEqual(problems(call(STEP_A, { data: [{ key: "", text: "{{nobody}}" }], outputs: [""] }), false), []);
  assert.deepEqual(problems(call(STEP_A, { url: "ftp://example.com" }), false), ["steps[0].url: invalid"]);
  assert.deepEqual(problems(call(STEP_A, { key: "Ticket" }), false), ["steps[0].key: invalid"]);
  assert.deepEqual(problems(call(STEP_A, { key: "a".repeat(33) }), false), ["steps[0].key: too_long"]);
  assert.deepEqual(problems(call(STEP_A, { key: "t" }), false, [call(STEP_B, { key: "t" })]), [
    "steps[1].key: invalid",
  ]);
  assert.deepEqual(
    problems(
      call(STEP_A, {
        data: [
          { key: "a b", text: "" },
          { key: "x", text: "" },
          { key: "x", text: "a\u0007" },
        ],
      }),
      false,
    ),
    ["steps[0].data[0].key: invalid", "steps[0].data[2].key: invalid"],
  );
  assert.deepEqual(problems(call(STEP_A, { data: [{ key: "a", text: "x".repeat(2001) }] }), false), [
    "steps[0].data[0].text: too_long",
  ]);
  assert.deepEqual(problems(call(STEP_A, { key: "t", outputs: ["Id", "id", "id"] }), false), [
    "steps[0].outputs[0]: invalid",
    "steps[0].outputs[2]: invalid",
  ]);
  const many = (n, item) => Array.from({ length: n }, () => item);
  assert.deepEqual(problems(call(STEP_A, { data: many(21, { key: "", text: "" }) }), false), [
    "steps[0].data: too_long",
  ]);
  assert.deepEqual(problems(call(STEP_A, { outputs: many(11, "") }), false), ["steps[0].outputs: too_long"]);
  const six = Array.from({ length: 6 }, (_, index) => call(`${STEP_A.slice(0, -1)}${index}`));
  assert.deepEqual(draftProblems(draft(six), false), [{ field: "steps", code: "too_long" }]);
});

test("a web request that runs has its address, its keys and names, and only placeholders known before it", () => {
  const address = "https://example.com/hook";
  const problems = (steps) => draftProblems(draft(steps), true).map((problem) => `${problem.field}: ${problem.code}`);
  assert.deepEqual(problems([call(STEP_A, { url: address, data: [{ key: "who", text: "{{trigger.member}}" }] })]), []);
  assert.deepEqual(problems([call(STEP_A)]), ["steps[0].url: required"]);
  assert.deepEqual(problems([call(STEP_A, { url: address, data: [{ key: " ", text: "a" }] })]), [
    "steps[0].data[0].key: required",
  ]);
  assert.deepEqual(problems([call(STEP_A, { url: address, outputs: ["id"] })]), ["steps[0].key: required"]);
  assert.deepEqual(problems([call(STEP_A, { url: address, key: "t", outputs: [" "] })]), [
    "steps[0].outputs[0]: required",
  ]);
  assert.deepEqual(
    problems([call(STEP_A, { url: address, key: "t", outputs: ["id"], data: [{ key: "a", text: "{{steps.t.id}}" }] })]),
    ["steps[0].data[0].text: invalid"],
  );
  assert.deepEqual(
    problems([
      call(STEP_A, { url: address, key: "t", outputs: ["id"] }),
      send(STEP_B, { kind: "run_channel" }, "Ticket {{steps.t.id}}"),
    ]),
    [],
  );
  // An output is text: no direct message goes to it.
  assert.deepEqual(
    problems([
      call(STEP_A, { url: address, key: "t", outputs: ["who"] }),
      send(STEP_B, { kind: "variable", variable: "steps.t.who" }, "Hi"),
    ]),
    ["steps[1].to.variable: invalid"],
  );
});

test("the address of a call is checked for its form only, and never more strictly than the server", () => {
  for (const good of [
    "https://example.com/hook?x=1",
    "http://hooks.example.com:8080",
    "HTTPS://Example.com",
    "https://example.com/#",
    "http://[::1]/x",
    "http://localhost:1/x",
  ]) {
    assert.equal(webRequestUrlProblem(good), null, good);
  }
  for (const bad of [
    "",
    "example.com",
    "ftp://example.com",
    "https://",
    "https:///x",
    "https://u:p@example.com",
    "https://example.com/#a",
  ]) {
    assert.equal(webRequestUrlProblem(bad), "invalid", bad);
  }
});

test("the hosts a workflow calls, each once as the server names them, and whether a call sends the text of a message", () => {
  const steps = [
    call(STEP_A, { url: "https://Hooks.Example.com/a" }),
    send(STEP_B),
    call(STEP_C, { url: "https://hooks.example.com/b", data: [{ key: "m", text: "x \\{{trigger.message.text}}" }] }),
    call("00000000-0000-4000-8000-00000000000d", { url: "http://[::1]:8080/x" }),
    call("00000000-0000-4000-8000-00000000000e", { url: "not an address" }),
    // As the server names them: a final dot is the same host, a name outside ASCII in its ASCII form.
    call("00000000-0000-4000-8000-00000000000f", { url: "https://hooks.example.com./c" }),
    call("00000000-0000-4000-8000-000000000010", { url: "https://Bücher.example/d" }),
    // An IPv6 address in one spelling, as the server names it too.
    call("00000000-0000-4000-8000-000000000011", { url: "https://[2606:4700:4700:0:0:0:0:1111]/e" }),
    call("00000000-0000-4000-8000-000000000012", { url: "https://[2606:4700:4700::1111]:8443/f" }),
    call("00000000-0000-4000-8000-000000000013", { url: "http://[::FFFF:10.0.0.1]/g" }),
  ];
  assert.deepEqual(hostsCalled(steps), [
    "hooks.example.com",
    "::1",
    "xn--bcher-kva.example",
    "2606:4700:4700::1111",
    "::ffff:a00:1",
  ]);
  assert.equal(sendsMessageText(steps), false);
  const said = [call(STEP_A, { data: [{ key: "m", text: "said {{ trigger.message.text }}" }] })];
  assert.equal(sendsMessageText(said), true);
  // Publishing takes it only where a message starts the run.
  const posted = (trigger) =>
    draftProblems(
      draft([call(STEP_A, { url: "https://example.com", data: [{ key: "m", text: "{{trigger.message.text}}" }] })], {
        trigger,
      }),
      true,
    ).map((problem) => `${problem.field}: ${problem.code}`);
  assert.deepEqual(posted(POSTED), []);
  assert.deepEqual(posted(MANUAL), ["steps[0].data[0].text: invalid"]);
});

test("the step a web request is summed up by its host; a draft without an address by its kind", () => {
  assert.equal(
    stepSummary(call(STEP_A, { url: "https://Hooks.Example.com/x?token=1" }), TEXTS, NAMES),
    "Web-Request an hooks.example.com",
  );
  assert.equal(stepSummary(call(STEP_A), TEXTS, NAMES), "Web-Request senden");
});

test("a web request is offered where the installation calls outside, until the workflow has five", () => {
  const types = ["send_message", "web_request"];
  assert.deepEqual(offeredStepTypes(types, [], true), [
    { type: "send_message", full: false },
    { type: "web_request", full: false },
  ]);
  assert.deepEqual(offeredStepTypes(types, [], false), [{ type: "send_message", full: false }]);
  const five = Array.from({ length: 5 }, (_, index) => call(`${STEP_A.slice(0, -1)}${index}`));
  assert.deepEqual(offeredStepTypes(types, five, true)[1], { type: "web_request", full: true });
});

test('switching "May address everybody" leaves web requests as they are, and a save\'s secret is never kept', () => {
  const steps = [call(STEP_A, { data: [{ key: "a", text: "@channel" }] })];
  assert.deepEqual(withMentionChannel(draft(steps), true).steps, steps);
  const saved = { id: "w", name: "Gruß", hasSecret: true, secret: "s3cr3t" };
  assert.deepEqual(withoutSecret(saved), { id: "w", name: "Gruß", hasSecret: true });
});

test("a step with buttons and a web request share the keys of a workflow, and an output is named as one", () => {
  const steps = [buttons(STEP_A, { key: "ticket" }), call(STEP_B, { key: "ticket", url: "https://example.com" })];
  assert.deepEqual(draftProblems(draft(steps), false), [{ field: "steps[1].key", code: "invalid" }]);
  assert.equal(newStep("web_request", STEP_C, [buttons(STEP_A, { key: "request" })]).key, "request_2");
  assert.equal(newStep("send_buttons", STEP_C, [call(STEP_A, { key: "choice" })]).key, "choice_2");
  // An output called like a variable of a step with buttons is still an output.
  const outputs = [call(STEP_A, { key: "t", outputs: ["member"] }), send(STEP_B)];
  const [output] = variablesAt(MANUAL, outputs, STEP_B).slice(-1);
  assert.deepEqual(output, { name: "steps.t.member", type: "text", output: true });
  assert.equal(variableLabel(output.name, {}, TEXTS.stepVariables, output.output), "Antwort member aus t");
  assert.equal(variableLabel("steps.t.member", {}, TEXTS.stepVariables), "wer in t wählte");
});

const DELAY = "00000000-0000-4000-8000-0000000000e1";

test("a wait takes a whole number of minutes, hours or days, from a minute to 30 days", () => {
  const problems = (step, complete) => draftProblems(draft([step]), complete);
  assert.deepEqual(newStep("delay", DELAY), { id: DELAY, type: "delay", amount: 1, unit: "days" });
  assert.deepEqual(problems({ id: DELAY, type: "delay" }, false), []);
  assert.deepEqual(problems({ id: DELAY, type: "delay" }, true), [
    { field: "steps[0].unit", code: "required" },
    { field: "steps[0].amount", code: "required" },
  ]);
  for (const [amount, unit] of [
    [1, "minutes"],
    [43200, "minutes"],
    [720, "hours"],
    [30, "days"],
  ]) {
    assert.deepEqual(problems({ id: DELAY, type: "delay", amount, unit }, true), [], `${amount} ${unit}`);
  }
  for (const [amount, unit] of [
    [0, "minutes"],
    [43201, "minutes"],
    [721, "hours"],
    [31, "days"],
    [1.5, "hours"],
  ]) {
    assert.deepEqual(
      problems({ id: DELAY, type: "delay", amount, unit }, false),
      [{ field: "steps[0].amount", code: "invalid" }],
      `${amount} ${unit}`,
    );
  }
  assert.deepEqual(problems({ id: DELAY, type: "delay", amount: 1, unit: "seconds" }, false), [
    { field: "steps[0].unit", code: "invalid" },
  ]);
  assert.equal(delayMaxAmount("minutes"), 43200);
  assert.equal(delayMaxAmount("hours"), 720);
  assert.equal(delayMaxAmount("days"), 30);
});

test("a reaction needs a trigger with a message: the editor offers it disabled otherwise, and publishing refuses it", () => {
  const reaction = { id: STEP_A, type: "add_reaction", emoji: "👀" };
  assert.equal(stepNotAllowed("add_reaction", "manual"), "needs_message");
  assert.equal(stepNotAllowed("add_reaction", "member_joined"), "needs_message");
  assert.equal(stepNotAllowed("add_reaction", "message_posted"), null);
  assert.equal(stepNotAllowed("add_reaction", "reaction_added"), null);
  for (const type of ["send_message", "send_buttons", "delay", "condition", "add_to_channel"]) {
    assert.equal(stepNotAllowed(type, "manual"), null, type);
  }
  // A draft may have it under any trigger, since its trigger changes while it is a draft.
  assert.deepEqual(draftProblems(draft([reaction]), false), []);
  assert.deepEqual(draftProblems(draft([reaction]), true), [{ field: "steps[0].type", code: "invalid" }]);
  assert.deepEqual(draftProblems(draft([reaction], { trigger: POSTED }), true), []);
  assert.deepEqual(draftProblems(draft([{ ...reaction, emoji: " " }], { trigger: POSTED }), true), [
    { field: "steps[0].emoji", code: "required" },
  ]);
  assert.deepEqual(draftProblems(draft([{ ...reaction, emoji: "eyes" }], { trigger: POSTED }), false), [
    { field: "steps[0].emoji", code: "invalid" },
  ]);
  assert.deepEqual(newStep("add_reaction", STEP_A), { id: STEP_A, type: "add_reaction", emoji: "" });
});

test("adding to a channel names whom and where; publishing wants both, each with the field of its kind", () => {
  const adding = (member, channel) => ({ id: STEP_A, type: "add_to_channel", member, channel });
  const fresh = newStep("add_to_channel", STEP_A, [], variablesAt({ kind: "manual" }, [], ""));
  assert.deepEqual(fresh, adding({ kind: "variable", variable: "trigger.member" }, { kind: "channel" }));
  // Nobody starts the run of a schedule: the step starts with a member still to choose.
  const scheduled = variablesAt({ kind: "schedule", repeat: "daily", time: "09:00" }, [], "");
  assert.deepEqual(newStep("add_to_channel", STEP_A, [], scheduled), adding({ kind: "member" }, { kind: "channel" }));
  assert.deepEqual(draftProblems(draft([fresh]), false), []);
  assert.deepEqual(draftProblems(draft([fresh]), true), [
    { field: "steps[0].channel.conversationId", code: "required" },
  ]);
  assert.deepEqual(draftProblems(draft([{ id: STEP_A, type: "add_to_channel" }]), true), [
    { field: "steps[0].member", code: "required" },
    { field: "steps[0].channel", code: "required" },
  ]);
  assert.deepEqual(
    draftProblems(draft([adding({ kind: "member", memberId: MEMBER }, { kind: "run_channel" })]), true),
    [],
  );
  assert.deepEqual(
    draftProblems(
      draft([adding({ kind: "variable", variable: "trigger.message.author" }, { kind: "run_channel" })]),
      true,
    ),
    [{ field: "steps[0].member.variable", code: "invalid" }],
  );
  assert.deepEqual(
    draftProblems(
      draft([adding({ kind: "variable", variable: "trigger.message.author" }, { kind: "run_channel" })], {
        trigger: REACTED,
      }),
      true,
    ),
    [],
  );
  assert.deepEqual(
    draftProblems(
      draft([
        adding(
          { kind: "variable", variable: "trigger.member", memberId: MEMBER },
          { kind: "run_channel", conversationId: CHANNEL },
        ),
      ]),
      false,
    ),
    [
      { field: "steps[0].member.memberId", code: "not_allowed" },
      { field: "steps[0].channel.conversationId", code: "not_allowed" },
    ],
  );
});

test("a condition holds 1 to 5 comparisons, each checked by the type of its variable", () => {
  const condition = (conditions) => ({ id: STEP_A, type: "condition", conditions });
  const fresh = newStep("condition", STEP_A, [], variablesAt(MANUAL, [], ""));
  assert.deepEqual(fresh, condition([{ variable: "trigger.member", operator: "is" }]));
  assert.deepEqual(draftProblems(draft([fresh]), false), []);
  assert.deepEqual(draftProblems(draft([fresh]), true), [
    { field: "steps[0].conditions[0].memberId", code: "required" },
  ]);
  assert.deepEqual(draftProblems(draft([condition([])]), true), [{ field: "steps[0].conditions", code: "required" }]);
  const six = Array.from({ length: 6 }, () => ({ variable: "workflow.name", operator: "is_empty" }));
  assert.deepEqual(draftProblems(draft([condition(six)]), false), [{ field: "steps[0].conditions", code: "too_long" }]);
  assert.deepEqual(
    draftProblems(
      draft([
        condition([
          { variable: "trigger.member", operator: "is", memberId: MEMBER },
          { variable: "trigger.channel", operator: "is_not", conversationId: CHANNEL },
          { variable: "workflow.name", operator: "contains", value: "Onboarding" },
        ]),
      ]),
      true,
    ),
    [],
  );
});

test("the summaries of the steps that wait, compare, react and add", () => {
  const summary = (step) => stepSummary(step, TEXTS, NAMES);
  assert.equal(summary({ id: STEP_A, type: "delay", amount: 2, unit: "hours" }), "2 hours warten");
  assert.equal(summary({ id: STEP_A, type: "delay" }), "Warten");
  assert.equal(summary({ id: STEP_A, type: "delay", amount: 3, unit: "weeks" }), "Warten");
  assert.equal(
    summary({ id: STEP_A, type: "condition", conditions: [{ variable: "x.y", operator: "is" }] }),
    "Nur weiter bei 1",
  );
  assert.equal(summary({ id: STEP_A, type: "condition" }), "Nur weiter bei 0");
  assert.equal(summary({ id: STEP_A, type: "add_reaction", emoji: " 👀 " }), "Mit 👀 reagieren");
  assert.equal(summary({ id: STEP_A, type: "add_reaction", emoji: "" }), "Reagieren");
  const adding = (member, channel) => summary({ id: STEP_A, type: "add_to_channel", member, channel });
  assert.equal(
    adding({ kind: "variable", variable: "trigger.member" }, { kind: "channel", conversationId: CHANNEL }),
    "wer den Lauf startet zu #general",
  );
  assert.equal(adding({ kind: "member", memberId: MEMBER }, { kind: "run_channel" }), "Ben zu diesem Channel");
  assert.equal(adding({ kind: "member" }, { kind: "channel", conversationId: MEMBER }), "jemand zu einem Channel");
  assert.equal(adding(undefined, undefined), "jemand zu einem Channel");
  // Whom a form gives is named by the label of its field, and who filled it in as such, as in the other summaries.
  const form = {
    id: STEP_B,
    type: "form",
    key: "trip",
    fields: [{ key: "who", label: "Reviewer", type: "member", required: false }],
  };
  const addingFrom = (variable) =>
    stepSummary(
      { id: STEP_A, type: "add_to_channel", member: { kind: "variable", variable }, channel: { kind: "run_channel" } },
      TEXTS,
      NAMES,
      { kind: "manual" },
      [form],
    );
  assert.equal(addingFrom("steps.trip.who"), "Reviewer aus trip zu diesem Channel");
  assert.equal(addingFrom("steps.trip.member"), "wer trip ausfüllte zu diesem Channel");
});

test('the texts of the steps that send follow "May address everybody"; the other steps stay as they are', () => {
  const wait = { id: STEP_B, type: "delay", amount: 1, unit: "days" };
  const changed = withMentionChannel(draft([send(STEP_A, { kind: "run_channel" }, "@here"), wait]), true);
  assert.equal(changed.steps[0].text, "<@here>");
  assert.deepEqual(changed.steps[1], wait);
});

test("what a start form keeps for a message stays in view while it has a problem, and only then", () => {
  const draftOf = (form) => draft([form]);
  const at = (form) => messageSettingsProblem(draftProblems(draftOf(form), false), "steps[0]");
  const form = {
    id: STEP_A,
    type: "form",
    key: "trip",
    title: "Trip",
    fields: [{ key: "where", label: "Where", type: "text" }],
  };
  assert.ok(isStartForm({ kind: "manual" }, [form], form));
  assert.equal(at(form), false);
  assert.equal(at({ ...form, buttonLabel: "x".repeat(LIMITS.buttonLabelLength + 1) }), true);
  assert.equal(at({ ...form, buttonLabel: "x".repeat(LIMITS.buttonLabelLength) }), false);
  assert.equal(at({ ...form, expiresInHours: 0 }), true);
  assert.equal(
    messageSettingsProblem([{ field: "steps[0].choosers.variables[0]", code: "invalid" }], "steps[0]"),
    true,
  );
  assert.equal(messageSettingsProblem([{ field: "steps[0].title", code: "required" }], "steps[0]"), false);
});
