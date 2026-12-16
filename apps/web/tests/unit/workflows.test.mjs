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
  destinationOf,
  draftProblems,
  EMPTY_WORKFLOW_CREATE,
  hasMessage,
  hasProblemUnder,
  insertText,
  mergeProblems,
  moveItem,
  NEW_BOT,
  newStep,
  newTrigger,
  placeholderFor,
  placeholders,
  problemAt,
  proposedTimeZone,
  reasonOf,
  runFailure,
  runOpen,
  runState,
  scheduleNote,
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
  withRepeat,
  withWeekday,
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
  assert.deepEqual(newTrigger("schedule"), { kind: "schedule", repeat: "weekly", time: "09:00", weekdays: ["monday"] });
});

test("whoever `trigger.member` is depends on the trigger", () => {
  const labels = { "trigger.member": "wer den Lauf startet", "trigger.channel": "der Channel" };
  const members = { reaction_added: "wer reagiert hat", member_joined: "wer dazukommt" };
  assert.equal(variableLabels("manual", labels, members)["trigger.member"], "wer den Lauf startet");
  assert.equal(variableLabels("reaction_added", labels, members)["trigger.member"], "wer reagiert hat");
  assert.equal(variableLabels("member_joined", labels, members)["trigger.channel"], "der Channel");
});

test("a channel's list says what starts a workflow, with its keywords or its emoji", () => {
  const texts = {
    message_posted: (keywords) => `Stichwörter: ${keywords}`,
    reaction_added: (emoji) => `Reaktion ${emoji}`,
    member_joined: "Wer dazukommt",
    schedule: "Zu festen Zeiten",
  };
  assert.equal(
    triggerDetail({ ...POSTED, keywords: ["outage", " ", " Störung "] }, texts),
    "Stichwörter: outage, Störung",
  );
  assert.equal(triggerDetail(REACTED, texts), "Reaktion 🎫");
  assert.equal(triggerDetail(JOINED, texts), "Wer dazukommt");
  assert.equal(triggerDetail(WEEKLY, texts), "Zu festen Zeiten");
  assert.equal(triggerDetail(MANUAL, texts), null);
  // A kind a later server added says nothing; the list names it by its label or as another trigger.
  assert.equal(triggerDetail({ kind: "webhook" }, texts), null);
});

const WEEKLY = { kind: "schedule", repeat: "weekly", time: "09:00", weekdays: ["monday"] };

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
  const labels = { "trigger.time": "Start des Laufs", "trigger.channel": "Channel" };
  assert.equal(variableLabels("schedule", labels, {}, { schedule: "Geplante Zeit" })["trigger.time"], "Geplante Zeit");
  assert.equal(variableLabels("manual", labels, {}, { schedule: "Geplante Zeit" })["trigger.time"], "Start des Laufs");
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
});

test("another repetition keeps the time and only the field it takes", () => {
  const nine = { kind: "schedule", repeat: "weekly", time: "08:30", weekdays: ["friday"] };
  assert.deepEqual(withRepeat(nine, "weekly"), nine);
  assert.deepEqual(withRepeat(nine, "once"), { kind: "schedule", repeat: "once", time: "08:30", date: "" });
  assert.deepEqual(withRepeat(nine, "daily"), { kind: "schedule", repeat: "daily", time: "08:30" });
  assert.deepEqual(withRepeat(nine, "monthly"), { kind: "schedule", repeat: "monthly", time: "08:30", dayOfMonth: 1 });
  assert.deepEqual(withRepeat(withRepeat(nine, "daily"), "weekly"), { ...nine, weekdays: ["monday"] });
  // The weekdays stay each once and Monday first, as the server keeps them.
  assert.deepEqual(withWeekday(["friday"], "monday", true), ["monday", "friday"]);
  assert.deepEqual(withWeekday(["monday", "friday"], "friday", false), ["monday"]);
  assert.deepEqual(withWeekday(["monday"], "monday", true), ["monday"]);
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
});
