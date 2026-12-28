import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  filledNames,
  gapKind,
  gapProblems,
  gapStep,
  holdsGap,
  openGaps,
  readWorkflowFile,
  refusedPlace,
  refusedType,
  sourceRefusal,
  stepPaths,
  textControl,
  trackGaps,
  valueAt,
} from "../../src/lib/workflow-files.ts";

// What the server would export (apps/server/internal/workflows/files.go): no IDs, the names in tables of their own.
function file(rest = {}) {
  return JSON.stringify({
    format: "nacho.workflow",
    version: 1,
    name: "Relay",
    emoji: "📡",
    description: "Passes it on",
    timeZone: "Europe/Berlin",
    trigger: { kind: "reaction_added", emoji: "🔖" },
    steps: [
      { type: "send_message", to: { kind: "channel", conversationId: "c-1" }, text: "Hi" },
      {
        type: "web_request",
        url: "https://Hooks.Example.com/a",
        data: [{ key: "t", text: "{{trigger.message.text}}" }],
      },
      {
        type: "branch",
        branches: [{ name: "A", conditions: [], steps: [{ type: "teleport" }] }],
        otherwise: [{ type: "delay", amount: 2, unit: "hours" }],
      },
    ],
    members: [{ id: "m-1", name: "Mia" }],
    channels: [
      { id: "c-1", name: "news" },
      { id: "c-2", name: null },
    ],
    groups: [],
    ...rest,
  });
}

test("a file is read only in the format and a version this client knows, and only up to its size", () => {
  const cases = {
    "too large": [file(), LIMITS.workflowFileBytes + 1, "too_large"],
    "no JSON": ["name: Relay", 12, "not_json"],
    "an array": ["[]", 2, "not_json"],
    "another format": [file({ format: "zapier" }), 10, "format"],
    "a later version": [file({ version: 2 }), 10, "later_version"],
    "no version": [file({ version: "1" }), 10, "version"],
    "version zero": [file({ version: 0 }), 10, "version"],
  };
  for (const [name, [content, bytes, problem]] of Object.entries(cases)) {
    const reading = readWorkflowFile(content, bytes);
    assert.equal(reading.ok, false, name);
    assert.equal(reading.ok ? null : reading.problem, problem, name);
  }
  assert.equal(readWorkflowFile(file(), LIMITS.workflowFileBytes).ok, true);
});

test("what a file does is read leniently, with every step in a line and the names of the file", () => {
  const reading = readWorkflowFile(file(), 100);
  assert.equal(reading.ok, true);
  if (!reading.ok) {
    return;
  }
  const { preview } = reading;
  assert.equal(preview.name, "Relay");
  assert.equal(preview.kind, "reaction_added");
  assert.deepEqual(preview.trigger, { kind: "reaction_added", emoji: "🔖" });
  assert.deepEqual(
    preview.lines.map((line) => [line.depth, "step" in line ? line.step.type : `unknown:${line.unknown}`]),
    [
      [0, "send_message"],
      [0, "web_request"],
      [0, "branch"],
      [1, "unknown:teleport"],
      [1, "delay"],
    ],
  );
  assert.equal(new Set(preview.lines.map((line) => line.key)).size, preview.lines.length);
  const relay = preview.steps[0];
  assert.deepEqual(relay?.type === "send_message" ? relay.to : null, { kind: "channel", conversationId: "c-1" });
  assert.equal(preview.names.channel("c-1"), "news");
  assert.equal(preview.names.channel("c-2"), null);
  assert.equal(preview.names.member("m-1"), "Mia");
  const wait = preview.steps[2]?.type === "branch" ? preview.steps[2].otherwise[0] : null;
  assert.deepEqual(wait, { id: wait?.id, type: "delay", unit: "hours", amount: 2 });
});

test("a value of another kind counts as missing, and a trigger the client does not know shows by its kind", () => {
  const reading = readWorkflowFile(
    file({
      name: 7,
      trigger: { kind: "telepathy" },
      steps: [
        "a text",
        { type: "send_message", to: { kind: "fax" }, text: 3 },
        { type: "delay", amount: 1.5, unit: "weeks" },
      ],
    }),
    100,
  );
  assert.equal(reading.ok, true);
  if (!reading.ok) {
    return;
  }
  assert.equal(reading.preview.name, "");
  assert.equal(reading.preview.trigger, null);
  assert.equal(reading.preview.kind, "telepathy");
  assert.deepEqual(
    reading.preview.lines.map((line) => ("step" in line ? line.step : `unknown:${line.unknown}`)),
    [
      "unknown:",
      { id: reading.preview.steps[0]?.id, type: "send_message" },
      { id: reading.preview.steps[1]?.id, type: "delay" },
    ],
  );
});

test("a refusal of the server names the type of step or trigger the file holds", () => {
  const content = file();
  assert.equal(refusedType(content, "source.file.steps[2].branches[0].steps[0].type"), "teleport");
  assert.equal(refusedType(content, "source.file.trigger.kind"), "reaction_added");
  assert.equal(refusedType(content, "source.file.steps[0].text"), null);
  assert.deepEqual(
    sourceRefusal([{ field: "source.file.steps[2].branches[0].steps[0].type", code: "invalid" }], content),
    {
      kind: "step",
      type: "teleport",
    },
  );
  assert.deepEqual(
    sourceRefusal(
      [
        { field: "name", code: "required" },
        { field: "source.file", code: "too_long" },
      ],
      null,
    ),
    {
      kind: "too_long",
    },
  );
  assert.deepEqual(sourceRefusal([{ field: "source.file.version", code: "invalid" }], content), { kind: "version" });
  assert.deepEqual(sourceRefusal([{ field: "source.file.steps[0].text", code: "too_long" }], content), {
    kind: "field",
    field: "steps[0].text",
  });
  assert.deepEqual(sourceRefusal([{ field: "source.key", code: "invalid" }], null), { kind: "template" });
  assert.deepEqual(sourceRefusal([{ field: "source.workflowId", code: "invalid" }], null), { kind: "copy" });
  // A type the client knows is refused for where it stands, as any other field; a copy has no file.
  const deep = JSON.stringify({ format: "nacho.workflow", version: 1, steps: [{ type: "branch" }] });
  assert.deepEqual(sourceRefusal([{ field: "source.file.steps[0].type", code: "invalid" }], deep), {
    kind: "field",
    field: "steps[0].type",
  });
  assert.deepEqual(sourceRefusal([{ field: "source.steps[0].url", code: "not_allowed" }], null), {
    kind: "draft",
    field: "steps[0].url",
  });
  assert.deepEqual(sourceRefusal([{ field: "source", code: "too_long" }], null), { kind: "draft_too_long" });
  assert.equal(sourceRefusal([{ field: "name", code: "required" }], null), null);
});

test("a place stays open while publishing would still ask for it, and follows its step when it moves", () => {
  const arrived = [
    { id: "a", type: "send_message", to: { kind: "channel" }, text: "Hi @Mia" },
    {
      id: "b",
      type: "branch",
      branches: [{ name: "A", conditions: [], steps: [{ id: "c", type: "send_message", to: { kind: "member" } }] }],
      otherwise: [],
    },
    { id: "d", type: "send_buttons", choosers: { kind: "members", memberIds: ["m-2"] } },
  ];
  const gaps = [
    { field: "steps[0].text", name: "Mia" },
    { field: "steps[0].to.conversationId", name: "news" },
    { field: "steps[1].branches[0].steps[0].to.memberId", name: null },
    { field: "steps[2].choosers.memberIds", name: "Ada" },
    { field: "trigger.kind", name: null },
  ];
  const tracked = trackGaps(gaps, arrived);
  assert.deepEqual(
    tracked.map(({ step, inner }) => `${step}:${inner}`),
    ["a:text", "a:to.conversationId", "c:to.memberId", "d:choosers.memberIds"],
  );
  const complete = [
    { field: "steps[0].to.conversationId", code: "required" },
    { field: "steps[1].branches[0].steps[0].to.memberId", code: "required" },
    { field: "steps[1].branches[0].steps[0].text", code: "required" },
  ];
  assert.deepEqual(openGaps(tracked, complete, arrived), gaps.slice(0, 4));
  // A list that still names somebody shows in the notice, not at its field.
  assert.deepEqual(gapProblems(gaps.slice(0, 4), complete), [
    { field: "steps[0].to.conversationId", code: "required" },
    { field: "steps[1].branches[0].steps[0].to.memberId", code: "required" },
  ]);
  // The first step moved behind the branch: its places move with it, at its new place.
  const moved = [arrived[1], arrived[0], arrived[2]];
  const movedComplete = [
    { field: "steps[0].branches[0].steps[0].to.memberId", code: "required" },
    { field: "steps[1].to.conversationId", code: "required" },
  ];
  assert.deepEqual(
    openGaps(tracked, movedComplete, moved).map(({ field }) => field),
    [
      "steps[1].text",
      "steps[1].to.conversationId",
      "steps[0].branches[0].steps[0].to.memberId",
      "steps[2].choosers.memberIds",
    ],
  );
  // The channel chosen, the text written anew, the list changed, the branch removed: nothing is left.
  const done = [
    { ...arrived[0], to: { kind: "channel", conversationId: "c" }, text: "Hi <@m>" },
    { ...arrived[2], choosers: { kind: "members", memberIds: ["m-2", "m-3"] } },
  ];
  assert.deepEqual(openGaps(tracked, [], done), []);
  assert.equal(holdsGap(gaps, "steps[1]"), true);
  assert.equal(holdsGap(gaps, "steps[1].branches[0].steps[0]"), true);
  assert.equal(holdsGap(gaps, "steps[3]"), false);
  assert.equal(holdsGap(gaps, "steps[1"), false);
  assert.deepEqual(
    [...stepPaths(arrived)],
    [
      ["a", "steps[0]"],
      ["b", "steps[1]"],
      ["c", "steps[1].branches[0].steps[0]"],
      ["d", "steps[2]"],
    ],
  );
});

test("a place inside a step goes once it is chosen, and never passes to another field", () => {
  const condition = (memberIds) => ({
    id: "s",
    type: "branch",
    branches: memberIds.map((memberId, at) => ({
      name: `B${at}`,
      conditions: [{ variable: "trigger.member", operator: "is", ...(memberId === null ? {} : { memberId }) }],
      steps: [],
    })),
    otherwise: [],
  });
  const arrived = [condition(["m-1", null])];
  const tracked = trackGaps([{ field: "steps[0].branches[1].conditions[0].memberId", name: "Ada" }], arrived);
  const asked = (at) => [{ field: `steps[0].branches[${at}].conditions[0].memberId`, code: "required" }];
  assert.deepEqual(openGaps(tracked, asked(1), arrived), [
    { field: "steps[0].branches[1].conditions[0].memberId", name: "Ada" },
  ]);
  // Ada's branch chosen and the other one emptied: the empty one is publishing's to ask for, not Ada's.
  assert.deepEqual(openGaps(tracked, asked(0), [condition([null, "m-1"])]), []);
  // Chosen, it goes.
  assert.deepEqual(openGaps(tracked, [], [condition(["m-1", "m-2"])]), []);
});

test("a place names its step and what it needs", () => {
  assert.equal(gapStep("steps[1].branches[0].steps[0].to.memberId"), "steps[1].branches[0].steps[0]");
  assert.equal(gapStep("steps[2].otherwise[1].channel.conversationId"), "steps[2].otherwise[1]");
  assert.equal(gapStep("steps[0].text"), "steps[0]");
  assert.equal(gapStep("trigger.kind"), null);
  assert.equal(gapKind("steps[0].to.conversationId"), "channel");
  assert.equal(gapKind("steps[0].choosers.memberIds"), "member");
  assert.equal(gapKind("steps[0].member.memberId"), "member");
  assert.equal(gapKind("steps[0].url"), "address");
  assert.equal(gapKind("steps[0].text"), "text");
  assert.equal(valueAt({ steps: [{ to: { kind: "thread" } }] }, "steps[0].to.kind"), "thread");
  assert.equal(valueAt({ steps: [] }, "steps[0].to.kind"), undefined);
  assert.equal(valueAt({ steps: "x" }, "steps[0]"), undefined);
});

test("a draft from a source takes its trigger and steps from there, and a copy what it may address", async () => {
  const { sourceCreateBody, NEW_BOT } = await import("../../src/lib/workflows.ts");
  const draft = { name: " Relay (copy) ", botId: NEW_BOT, botName: " Relay " };
  assert.deepEqual(sourceCreateBody(draft, { kind: "file", file: "{}" }), {
    name: "Relay (copy)",
    source: { kind: "file", file: "{}" },
    bot: { name: "Relay" },
  });
  assert.deepEqual(
    sourceCreateBody(
      { ...draft, botId: "b-1" },
      { kind: "template", key: "weekly-check-in" },
      { timeZone: "Europe/Berlin" },
    ),
    {
      name: "Relay (copy)",
      source: { kind: "template", key: "weekly-check-in" },
      timeZone: "Europe/Berlin",
      botId: "b-1",
    },
  );
  // A copy that does not say may address everybody as the server reads the original.
  assert.equal("mentionChannel" in sourceCreateBody(draft, { kind: "copy", workflowId: "w-1" }), false);
  assert.equal(
    sourceCreateBody(draft, { kind: "copy", workflowId: "w-1" }, { mentionChannel: false }).mentionChannel,
    false,
  );
});

test("a file nested deeper than steps branch may nest is read without going deeper", () => {
  // Written as text: a recursive serializer would itself go past the stack of a smaller runner.
  const levels = 3000;
  const steps = `${'[{"type":"branch","branches":[],"otherwise":'.repeat(levels)}[{"type":"web_request","url":"https://deep.example/"}]${"}]".repeat(levels)}`;
  const content = `{"format":"nacho.workflow","version":1,"name":"Deep","steps":${steps}}`;
  const reading = readWorkflowFile(content, content.length);
  assert.equal(reading.ok, true);
  if (!reading.ok) {
    return;
  }
  // The server refuses a step branch that deep; the preview shows the levels a workflow may have, and no more.
  assert.equal(Math.max(...reading.preview.lines.map((line) => line.depth)), LIMITS.branchLevels);
});

test("a file with more steps than a workflow may have shows the first of them and says so", () => {
  const step = '{"type":"delay","amount":1,"unit":"days"}';
  const content = `{"format":"nacho.workflow","version":1,"steps":[${Array(LIMITS.stepsPerWorkflow + 20)
    .fill(step)
    .join(",")}]}`;
  const reading = readWorkflowFile(content, content.length);
  assert.equal(reading.ok && reading.preview.tooMany, true);
  assert.equal(reading.ok ? reading.preview.lines.length : 0, LIMITS.stepsPerWorkflow);
});

test("the preview of a step sending to an answer of a form knows it is a channel", async () => {
  const { variablesAt } = await import("../../src/lib/workflows.ts");
  const content = JSON.stringify({
    format: "nacho.workflow",
    version: 1,
    trigger: { kind: "manual" },
    steps: [
      { type: "form", key: "request", title: "R", fields: [{ key: "room", label: "Room", type: "channel" }] },
      { type: "send_message", to: { kind: "variable", variable: "steps.request.room" }, text: "Hi" },
    ],
  });
  const reading = readWorkflowFile(content, content.length);
  assert.equal(reading.ok, true);
  if (!reading.ok || reading.preview.trigger === null) {
    return;
  }
  const second = reading.preview.steps[1];
  const held = variablesAt(reading.preview.trigger, reading.preview.steps, second?.id ?? "").find(
    (variable) => variable.name === "steps.request.room",
  );
  assert.equal(held?.type, "channel");
});

test("the preview of a step sending to a variable of a webhook knows it is a channel", async () => {
  const { variablesAt } = await import("../../src/lib/workflows.ts");
  const content = JSON.stringify({
    format: "nacho.workflow",
    version: 1,
    trigger: { kind: "webhook", variables: [{ key: "room", type: "channel", required: true }] },
    steps: [{ type: "send_message", to: { kind: "variable", variable: "trigger.data.room" }, text: "Hi" }],
  });
  const reading = readWorkflowFile(content, content.length);
  assert.equal(reading.ok, true);
  if (!reading.ok || reading.preview.trigger === null) {
    return;
  }
  const first = reading.preview.steps[0];
  const held = variablesAt(reading.preview.trigger, reading.preview.steps, first?.id ?? "").find(
    (variable) => variable.name === "trigger.data.room",
  );
  assert.equal(held?.type, "channel");
});

test("a call inside a branch shows its host in the preview", async () => {
  const { hostsCalled } = await import("../../src/lib/workflows.ts");
  const content = JSON.stringify({
    format: "nacho.workflow",
    version: 1,
    steps: [
      {
        type: "branch",
        branches: [{ name: "A", conditions: [], steps: [{ type: "web_request", url: "https://inner.example/x" }] }],
        otherwise: [{ type: "web_request", url: "https://other.example/" }],
      },
    ],
  });
  const reading = readWorkflowFile(content, content.length);
  assert.equal(reading.ok, true);
  assert.deepEqual(reading.ok ? hostsCalled(reading.preview.steps) : [], ["inner.example", "other.example"]);
});

test("a place that is still asked for at its own field keeps it, after another of its kind was chosen", () => {
  const branch = (first, second) => ({
    id: "s",
    type: "branch",
    branches: [first, second].map((memberId, at) => ({
      name: `B${at}`,
      conditions: [{ variable: "trigger.member", operator: "is", ...(memberId === null ? {} : { memberId }) }],
      steps: [],
    })),
    otherwise: [],
  });
  const arrived = [branch(null, null)];
  const tracked = trackGaps(
    [
      { field: "steps[0].branches[0].conditions[0].memberId", name: "Ada" },
      { field: "steps[0].branches[1].conditions[0].memberId", name: "Bob" },
    ],
    arrived,
  );
  const asked = (...at) =>
    at.map((index) => ({ field: `steps[0].branches[${index}].conditions[0].memberId`, code: "required" }));
  // Ada's place chosen first, as it has the focus: Bob's stays Bob's.
  assert.deepEqual(openGaps(tracked, asked(1), [branch("m-1", null)]), [
    { field: "steps[0].branches[1].conditions[0].memberId", name: "Bob" },
  ]);
  // Bob's chosen first: Ada's stays Ada's.
  assert.deepEqual(openGaps(tracked, asked(0), [branch(null, "m-2")]), [
    { field: "steps[0].branches[0].conditions[0].memberId", name: "Ada" },
  ]);
});

test("a place inside a branch is found by the name of its branch after the branches moved", () => {
  const step = (order, chosen = {}) => ({
    id: "s",
    type: "branch",
    branches: order.map((name) => ({
      name,
      conditions: [
        {
          variable: "trigger.member",
          operator: "is",
          ...(chosen[name] === undefined ? {} : { memberId: chosen[name] }),
        },
      ],
      steps: [],
    })),
    otherwise: [],
  });
  const tracked = trackGaps(
    [
      { field: "steps[0].branches[0].conditions[0].memberId", name: "Ada" },
      { field: "steps[0].branches[1].conditions[0].memberId", name: "Bob" },
    ],
    [step(["Approved", "Declined"])],
  );
  const asked = (...at) =>
    at.map((index) => ({ field: `steps[0].branches[${index}].conditions[0].memberId`, code: "required" }));
  // Ada's place chosen, then Bob's branch moved up: Bob's place goes with his branch, and Ada's stays chosen.
  assert.deepEqual(openGaps(tracked, asked(0), [step(["Declined", "Approved"], { Approved: "m-1" })]), [
    { field: "steps[0].branches[0].conditions[0].memberId", name: "Bob" },
  ]);
});

test("a place inside a branch goes with its branch, and stays nowhere else", () => {
  const branch = (name, memberId) => ({
    name,
    conditions: [{ variable: "trigger.member", operator: "is", ...(memberId === null ? {} : { memberId }) }],
    steps: [],
  });
  const step = (...branches) => ({ id: "s", type: "branch", branches, otherwise: [] });
  const tracked = trackGaps(
    [{ field: "steps[0].branches[0].conditions[0].memberId", name: "Ada" }],
    [step(branch("Approved", null), branch("Declined", "m-2"))],
  );
  const asked = [{ field: "steps[0].branches[0].conditions[0].memberId", code: "required" }];
  // Ada's branch removed, and another with an empty comparison moved into its place: Ada's place is gone with it.
  assert.deepEqual(openGaps(tracked, asked, [step(branch("Declined", null))]), []);
  // Two branches renamed alike: the place stays where its branch still has the name.
  assert.deepEqual(openGaps(tracked, asked, [step(branch("Approved", null), branch("Approved", "m-2"))]), [
    { field: "steps[0].branches[0].conditions[0].memberId", name: "Ada" },
  ]);
});

test("a text place focuses its own field: the text of a message, a field of a call's data", () => {
  assert.deepEqual(textControl("steps[0].text"), { testId: "step-text", index: 0 });
  assert.deepEqual(textControl("steps[1].branches[0].steps[2].text"), { testId: "step-text", index: 0 });
  assert.deepEqual(textControl("steps[0].data[3].text"), { testId: "step-data-text", index: 3 });
  // Another text takes the card's first field.
  assert.equal(textControl("steps[0].intro"), null);
  assert.equal(textControl("steps[0].branches[1].name"), null);
  assert.equal(textControl("trigger.keywords[0]"), null);
});

test("a template or a file names the draft and its bot until the person writes names of their own", () => {
  const none = { name: "", botName: "" };
  assert.deepEqual(filledNames(none, none, "Welcome"), { name: "Welcome", botName: "Welcome" });
  const filled = { name: "Welcome", botName: "Welcome" };
  assert.deepEqual(filledNames(filled, filled, "Check-in"), { name: "Check-in", botName: "Check-in" });
  assert.deepEqual(filledNames({ name: "Mine", botName: "Welcome" }, filled, "Check-in"), {
    name: "Mine",
    botName: "Check-in",
  });
});

test("a refusal names its place by steps and branches", () => {
  const words = {
    step: ({ position }) => `step ${position}`,
    branch: ({ position }) => `branch ${position}`,
    otherwise: "otherwise",
    separator: ", ",
  };
  assert.equal(refusedPlace("steps[2].branches[0].steps[1].text", words), "step 3, branch 1, step 2");
  assert.equal(refusedPlace("steps[0].otherwise[3].url", words), "step 1, otherwise, step 4");
  assert.equal(refusedPlace("trigger.kind", words), "trigger.kind");
  assert.equal(refusedPlace("steps[0]", words), "step 1");
  assert.equal(refusedPlace("steps[0].branches[1].steps[2]", words), "step 1, branch 2, step 3");
});

test("the name of a copy says so and stays within the length of a name", async () => {
  const { proposedCopyName } = await import("../../src/lib/workflows.ts");
  const named = ({ name }) => `${name} (copy)`;
  assert.equal(proposedCopyName(" Standup ", named), "Standup (copy)");
  const long = proposedCopyName("x".repeat(LIMITS.workflowNameLength), named);
  assert.equal([...long].length, LIMITS.workflowNameLength);
  assert.ok(long.endsWith(" (copy)"));
  assert.equal([...proposedCopyName("🎉".repeat(80), named)].length, LIMITS.workflowNameLength);
});
