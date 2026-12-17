import assert from "node:assert/strict";
import test from "node:test";
import { ApiError, clientError } from "../../src/lib/api/errors.ts";
import {
  activatableChannels,
  allSteps,
  cancellationOutcome,
  channelEntry,
  channelWorkflowRights,
  createDraftChanged,
  createProblems,
  DATA_VARIABLE,
  dataVariableType,
  destinationOf,
  draftProblems,
  EMPTY_WORKFLOW_CREATE,
  hasMessage,
  hasProblemUnder,
  hookCallExample,
  insertText,
  mergeProblems,
  moveItem,
  NEW_BOT,
  newStep,
  newTrigger,
  newTriggerVariable,
  placeholderFor,
  placeholders,
  problemAt,
  proposedTimeZone,
  reasonOf,
  runFailure,
  runOpen,
  runState,
  startableWorkflows,
  startListProblem,
  stepSummary,
  stepTextField,
  storedStepText,
  timeZoneOptions,
  triggerDetail,
  variableLabels,
  variablesAt,
  withMentionChannel,
  workflowCreateBody,
  workflowDraft,
  workflowStatus,
  workflowUpdate,
} from "../../src/lib/workflows.ts";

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

test("each destination needs its own field, and a direct message by variable a member", () => {
  const steps = [
    send(STEP_A, { kind: "channel" }, "a"),
    send(STEP_B, { kind: "member" }, "b"),
    send("00000000-0000-4000-8000-00000000000c", { kind: "variable", variable: "trigger.channel" }, "c"),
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
  sendMessage: {
    runChannel: "Nachricht in diesen Channel",
    thread: "Antwort im Thread",
    channel: (name) => `Nachricht an #${name}`,
    someChannel: "Nachricht an einen Channel",
    member: (name) => `Direktnachricht an ${name}`,
    someMember: "Direktnachricht",
    variable: (label) => `Direktnachricht an ${label}`,
    nowhere: "Nachricht senden",
  },
  variables: { "trigger.member": "wer den Lauf startet" },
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

test("the state of a workflow and why it does not run", () => {
  assert.deepEqual(workflowStatus({ state: "draft", inactiveReason: "draft" }), { badge: "draft", reason: null });
  // A draft whose bot is gone could not run even published: it says why.
  assert.deepEqual(workflowStatus({ state: "draft", inactiveReason: "bot_gone" }), {
    badge: "draft",
    reason: "bot_gone",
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
  assert.equal(runFailure(null), null);
  assert.equal(runFailure("recipient_gone"), "recipient_gone");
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
  assert.deepEqual(channelWorkflowRights("member", {}, joined), { see: true, manage: false, activate: false });
  assert.deepEqual(channelWorkflowRights("member", { membersMayManageBots: true }, joined), {
    see: true,
    manage: true,
    activate: true,
  });
  assert.deepEqual(channelWorkflowRights("owner", {}, { ...joined, archivedAt: "2026-12-01T00:00:00Z" }), {
    see: true,
    manage: true,
    activate: false,
  });
  // Not in the channel, and a direct message, show nothing.
  assert.deepEqual(channelWorkflowRights("owner", {}, { ...joined, membership: null }), {
    see: false,
    manage: false,
    activate: false,
  });
  // A guest in the channel sees none of it: what the Space has built is closed to guests (3.3).
  assert.deepEqual(channelWorkflowRights("guest", { membersMayManageBots: true }, joined), {
    see: false,
    manage: false,
    activate: false,
  });
  assert.deepEqual(channelWorkflowRights("owner", {}, { ...joined, kind: "dm" }), {
    see: false,
    manage: false,
    activate: false,
  });
});

test("the editor offers the person's own channels that take a workflow, by name", () => {
  const channel = (id, name, extra = {}) => ({
    id,
    name,
    kind: "public",
    membership: { lastReadSeq: 0 },
    archivedAt: null,
    ...extra,
  });
  const offered = activatableChannels(
    [
      channel("1", "zeta"),
      channel("2", "alpha"),
      channel("3", "archived", { archivedAt: "2026-12-01T00:00:00Z" }),
      channel("4", "foreign", { membership: null }),
      channel("5", null, { kind: "dm" }),
      channel("6", "secret", { kind: "private" }),
      channel("7", "already"),
    ],
    new Set(["7"]),
  );
  assert.deepEqual(
    offered.map((entry) => entry.id),
    ["2", "6", "1"],
  );
});

test("the composer offers what starts by hand and can be started now", () => {
  const workflows = [
    { id: "a", trigger: MANUAL, startable: true },
    { id: "b", trigger: MANUAL, startable: false },
    { id: "c", trigger: { kind: "schedule" }, startable: true },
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

test("the time zone comes from the browser where the server takes its name; UTC leads the choice", () => {
  assert.equal(proposedTimeZone("Europe/Berlin"), "Europe/Berlin");
  assert.equal(proposedTimeZone("America/Argentina/Buenos_Aires"), "America/Argentina/Buenos_Aires");
  assert.equal(proposedTimeZone("Etc/GMT+5"), "Etc/GMT+5");
  assert.equal(proposedTimeZone("UTC"), "UTC");
  assert.equal(proposedTimeZone("local"), "UTC");
  assert.equal(proposedTimeZone(""), "UTC");
  assert.deepEqual(timeZoneOptions(["Europe/Berlin", "America/New_York", "UTC", "weird"], "Asia/Tokyo"), [
    "UTC",
    "America/New_York",
    "Asia/Tokyo",
    "Europe/Berlin",
  ]);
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
  const workflow = { id: "w", name: "Gruß", emoji: "👋", description: "", trigger: MANUAL, state: "published" };
  assert.deepEqual(channelEntry(workflow), {
    id: "w",
    name: "Gruß",
    emoji: "👋",
    description: "",
    trigger: MANUAL,
    startable: true,
  });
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
});

test("whoever `trigger.member` is depends on the trigger", () => {
  const labels = { "trigger.member": "wer den Lauf startet", "trigger.channel": "der Channel" };
  const members = { reaction_added: "wer reagiert hat", member_joined: "wer dazukommt" };
  const data = (key) => `„${key}“ aus dem Aufruf`;
  assert.equal(variableLabels(MANUAL, labels, members, data)["trigger.member"], "wer den Lauf startet");
  assert.equal(variableLabels(REACTED, labels, members, data)["trigger.member"], "wer reagiert hat");
  assert.equal(variableLabels(JOINED, labels, members, data)["trigger.channel"], "der Channel");
  // A variable a call hands over goes by its key.
  const hooked = variableLabels(HOOKED, labels, members, data);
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
  // A channel or a text holds no member a direct message could go to.
  assert.deepEqual(draftProblems(step({ kind: "variable", variable: "trigger.data.room" }, "Hallo"), true), [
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
    message_posted: (keywords) => `Stichwörter: ${keywords}`,
    reaction_added: (emoji) => `Reaktion ${emoji}`,
    member_joined: "Wer dazukommt",
    webhook: "Wenn ein System die Adresse aufruft",
  };
  assert.equal(
    triggerDetail({ ...POSTED, keywords: ["outage", " ", " Störung "] }, texts),
    "Stichwörter: outage, Störung",
  );
  assert.equal(triggerDetail(REACTED, texts), "Reaktion 🎫");
  assert.equal(triggerDetail(JOINED, texts), "Wer dazukommt");
  assert.equal(triggerDetail(HOOKED, texts), "Wenn ein System die Adresse aufruft");
  assert.equal(triggerDetail(MANUAL, texts), null);
  // A kind a later server added says nothing; the list names it by its label or as another trigger.
  assert.equal(triggerDetail({ kind: "schedule" }, texts), null);
});
