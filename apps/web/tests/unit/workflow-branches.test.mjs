import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import { codeReader } from "../../src/lib/markdown-syntax.ts";
import {
  allSteps,
  comparisonsSummary,
  draftProblems,
  eachStep,
  innerLists,
  locateStep,
  misplacedProblems,
  misplacedVariables,
  moveStep,
  moveTargets,
  newStep,
  placeOf,
  proposedBranchName,
  runWays,
  stepNotAllowed,
  stepSummary,
  variablesAt,
  withinText,
  withMentionChannel,
} from "../../src/lib/workflows.ts";

// Step branches in the web client (specification 3.25): the lists they hold, what a step sees inside them, the checks
// that mirror the server's, and moving a step from one list into another.

const MANUAL = { kind: "manual" };
let counter = 0;
const id = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;

function send(text = "Hallo", extra = {}) {
  return { id: id(), type: "send_message", to: { kind: "run_channel" }, text, ...extra };
}

function ask(key) {
  return {
    id: id(),
    type: "send_buttons",
    key,
    to: { kind: "run_channel" },
    text: "Frage",
    buttons: [{ label: "Ja", style: "plain" }],
    choosers: { kind: "everyone" },
    expiresInHours: 24,
  };
}

const always = [{ variable: "workflow.name", operator: "is_not_empty" }];

function branch(name, steps = [], conditions = always) {
  return { name, conditions, steps };
}

function split(branches, otherwise = []) {
  return { id: id(), type: "branch", branches, otherwise };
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

const fields = (problems) => problems.map((problem) => `${problem.field}: ${problem.code}`);

test("a step branch holds its branches in their order and otherwise behind them", () => {
  const first = send("a");
  const second = send("b");
  const other = send("c");
  const step = split([branch("A", [first]), branch("B", [second])], [other]);
  assert.deepEqual(innerLists(step), [[first], [second], [other]]);
  assert.deepEqual(
    allSteps([step]).map((one) => one.id),
    [step.id, first.id, second.id, other.id],
  );
  assert.deepEqual(innerLists(send()), []);
});

test("every step of the tree has its path as the server names fields", () => {
  const inner = send();
  const deeper = send();
  const nested = split([branch("X", [deeper]), branch("Y")]);
  const tree = [send(), split([branch("A", [inner]), branch("B", [nested])], [send()])];
  const paths = [];
  eachStep(tree, (_, path, level) => paths.push(`${path} ${level}`));
  assert.deepEqual(paths, [
    "steps[0] 0",
    "steps[1] 0",
    "steps[1].branches[0].steps[0] 1",
    "steps[1].branches[1].steps[0] 1",
    "steps[1].branches[1].steps[0].branches[0].steps[0] 2",
    "steps[1].otherwise[0] 1",
  ]);
});

test("a step sees what certainly ran before it: earlier in its list and before the step branch around it", () => {
  const before = ask("before");
  const inside = ask("inside");
  const afterInside = send();
  const inOther = send();
  const step = split([branch("A", [inside, afterInside]), branch("B", [inOther])]);
  const after = send();
  const tree = [before, step, after];
  const names = (step) => variablesAt(MANUAL, tree, step.id).map((variable) => variable.name);
  assert.ok(names(afterInside).includes("steps.inside.button"));
  assert.ok(names(afterInside).includes("steps.before.button"));
  // Another branch, and the step after the step branch, cannot count on what a branch provides.
  assert.ok(!names(inOther).includes("steps.inside.button"));
  assert.ok(!names(after).includes("steps.inside.button"));
  assert.ok(names(after).includes("steps.before.button"));
  // The comparisons of the step branch itself see what came before it.
  assert.ok(names(step).includes("steps.before.button"));
  assert.ok(!names(step).includes("steps.inside.button"));
});

test("publishing wants two to five branches, each with its name and a comparison", () => {
  const one = split([branch("Nur einer")]);
  assert.deepEqual(fields(draftProblems(draft([one]), true)), ["steps[0].branches: too_short"]);
  // A draft may have fewer, and leave names and comparisons out.
  assert.deepEqual(draftProblems(draft([split([branch("", [], [])])]), false), []);
  const unnamed = split([branch(" ", [], []), branch("B")]);
  assert.deepEqual(fields(draftProblems(draft([unnamed]), true)), [
    "steps[0].branches[0].name: required",
    "steps[0].branches[0].conditions: required",
  ]);
  const six = split(Array.from({ length: LIMITS.branchesPerStep + 1 }, (_, index) => branch(`B${index}`)));
  assert.deepEqual(fields(draftProblems(draft([six]), false)), ["steps[0].branches: too_long"]);
  const long = split([branch("x".repeat(LIMITS.branchNameLength + 1)), branch("B")]);
  assert.deepEqual(fields(draftProblems(draft([long]), false)), ["steps[0].branches[0].name: too_long"]);
  assert.deepEqual(draftProblems(draft([split([branch("x".repeat(LIMITS.branchNameLength)), branch("B")])]), true), []);
});

test("the comparisons of a branch are checked as those of a condition, at the place of the step branch", () => {
  const step = split([
    branch("A", [], [{ variable: "steps.later.button", operator: "equals", value: "Ja" }]),
    branch("B", [], [{ variable: "trigger.member", operator: "is" }]),
  ]);
  assert.deepEqual(fields(draftProblems(draft([step, ask("later")]), true)), [
    "steps[0].branches[0].conditions[0].variable: invalid",
    "steps[0].branches[1].conditions[0].memberId: required",
  ]);
});

test("a step branch holds one more step branch, that one none, also in a draft", () => {
  const third = split([branch("C"), branch("D")]);
  const second = split([branch("A", [third]), branch("B")]);
  const tree = [split([branch("X", [second]), branch("Y")])];
  assert.deepEqual(fields(draftProblems(draft(tree), false)), [
    "steps[0].branches[0].steps[0].branches[0].steps[0].type: invalid",
  ]);
  assert.deepEqual(
    draftProblems(draft([split([branch("A", [split([branch("C"), branch("D")])]), branch("B")])]), true),
    [],
  );
  assert.equal(stepNotAllowed("branch", "manual", 0), null);
  assert.equal(stepNotAllowed("branch", "manual", 1), null);
  assert.equal(stepNotAllowed("branch", "manual", 2), "too_deep");
  assert.equal(stepNotAllowed("send_message", "manual", 2), null);
  assert.equal(stepNotAllowed("add_reaction", "manual", 0), "needs_message");
});

test("every step in every list counts toward the limit", () => {
  const inside = Array.from({ length: 24 }, () => send());
  const otherwise = Array.from({ length: 24 }, () => send());
  const fifty = [send(), split([branch("A", inside), branch("B")], otherwise)];
  assert.equal(allSteps(fifty).length, LIMITS.stepsPerWorkflow);
  assert.deepEqual(draftProblems(draft(fifty), true), []);
  const more = [...fifty, send()];
  assert.deepEqual(fields(draftProblems(draft(more), false)), ["steps: too_long"]);
});

test("a key names its variables once in the whole tree: the first step that has it keeps it", () => {
  const tree = [split([branch("A", [ask("choice")]), branch("B", [ask("choice")])]), ask("choice")];
  assert.deepEqual(fields(draftProblems(draft(tree), false)), [
    "steps[0].branches[1].steps[0].key: invalid",
    "steps[1].key: invalid",
  ]);
});

test("what a step inside a branch provides is refused after the step branch when publishing", () => {
  const tree = [split([branch("A", [ask("inner")]), branch("B")]), send("{{steps.inner.button}}")];
  assert.deepEqual(fields(draftProblems(draft(tree), true)), ["steps[1].text: invalid"]);
});

test("a step moved away from a variable it uses is marked at once with what it uses", () => {
  const question = ask("choice");
  const uses = send("Gewählt: {{steps.choice.button}} von {{trigger.member}}");
  assert.deepEqual(misplacedVariables(MANUAL, [question, uses], uses), []);
  // Before the step that provides it, the variable is not available.
  assert.deepEqual(misplacedVariables(MANUAL, [uses, question], uses), [
    { field: ".text", name: "steps.choice.button" },
  ]);
  assert.deepEqual(fields(misplacedProblems(MANUAL, [uses, question])), ["steps[0].text: invalid"]);
  // Out of the branch the step that provides it stands in, too.
  const tree = [split([branch("A", [question]), branch("B")]), uses];
  assert.deepEqual(fields(misplacedProblems(MANUAL, tree)), ["steps[1].text: invalid"]);
  // A name the workflow does not know at all is no step moved away from it: publishing says so.
  assert.deepEqual(misplacedVariables(MANUAL, [send("{{steps.nobody.button}}")], send()), []);
  const typo = send("{{steps.nobody.button}}");
  assert.deepEqual(misplacedVariables(MANUAL, [typo], typo), []);
  // A variable of another trigger is not one of this workflow.
  const author = send("{{trigger.message.author}}");
  assert.deepEqual(misplacedVariables(MANUAL, [author], author), []);
});

test("the variables a step names: destination, whom it adds, who may choose, its comparisons and its branches'", () => {
  const question = ask("choice");
  const direct = send("x", { to: { kind: "variable", variable: "steps.choice.member" } });
  const adds = {
    id: id(),
    type: "add_to_channel",
    member: { kind: "variable", variable: "steps.choice.member" },
    channel: { kind: "run_channel" },
  };
  const checks = {
    id: id(),
    type: "condition",
    conditions: [{ variable: "steps.choice.button", operator: "is_empty" }],
  };
  const chooses = { ...ask("other"), choosers: { kind: "members", memberIds: [], variables: ["steps.choice.member"] } };
  const splits = split([branch("A", [], [{ variable: "steps.choice.button", operator: "is_empty" }]), branch("B")]);
  const tree = [direct, adds, checks, chooses, splits, question];
  assert.deepEqual(fields(misplacedProblems(MANUAL, tree)), [
    "steps[0].to.variable: invalid",
    "steps[1].member.variable: invalid",
    "steps[2].conditions[0].variable: invalid",
    "steps[3].choosers.variables[0]: invalid",
    "steps[4].branches[0].conditions[0].variable: invalid",
  ]);
});

test("a new step branch has two named branches with a comparison each and an empty otherwise", () => {
  const available = variablesAt(MANUAL, [], "");
  const step = newStep("branch", "id", [], available, ({ position }) => `Zweig ${position}`);
  assert.deepEqual(step, {
    id: "id",
    type: "branch",
    branches: [
      { name: "Zweig 1", conditions: [{ variable: "trigger.member", operator: "is" }], steps: [] },
      { name: "Zweig 2", conditions: [{ variable: "trigger.member", operator: "is" }], steps: [] },
    ],
    otherwise: [],
  });
  const name = ({ position }) => `Zweig ${position}`;
  assert.equal(proposedBranchName(step.branches, name), "Zweig 3");
  assert.equal(proposedBranchName([branch("Zweig 3"), branch("B")], name), "Zweig 4");
});

test('the texts inside a step branch follow "May address everybody" too', () => {
  const inner = send("@channel innen");
  const other = send("@here sonst");
  const step = split([branch("A", [inner]), branch("B")], [other]);
  const changed = withMentionChannel(draft([step]), true, codeReader(true));
  const [made] = changed.steps;
  assert.equal(made.branches[0].steps[0].text, "<@channel> innen");
  assert.equal(made.otherwise[0].text, "<@here> sonst");
  assert.equal(made.branches[1].name, "B");
});

test('"Move to …" offers the lists next to a step\'s own and moves it there', () => {
  const top = send("oben");
  const inA = send("in A");
  const inOther = send("sonst");
  const step = split([branch("A", [inA]), branch("B")], [inOther]);
  const tree = [top, step];
  const offered = (stepId) =>
    moveTargets(tree, stepId).map((target) => ({ kind: target.kind, step: target.step, index: target.index }));
  // A step next to a step branch goes into one of its lists, behind the steps there.
  assert.deepEqual(offered(top.id), [
    { kind: "branch", step: 2, index: 1 },
    { kind: "branch", step: 2, index: 0 },
    { kind: "otherwise", step: 2, index: 1 },
  ]);
  // A step in a branch goes into another list of its step branch, or out of it, right behind it.
  assert.deepEqual(offered(inA.id), [
    { kind: "branch", step: null, index: 0 },
    { kind: "otherwise", step: null, index: 1 },
    { kind: "around", step: 2, index: 2 },
  ]);
  const [intoB] = moveTargets(tree, inA.id);
  const moved = moveStep(tree, inA.id, intoB.to, intoB.index);
  assert.deepEqual(
    moved[1].branches.map((one) => one.steps.map((entry) => entry.text)),
    [[], ["in A"]],
  );
  const out = moveTargets(tree, inA.id).find((target) => target.kind === "around");
  const back = moveStep(tree, inA.id, out.to, out.index);
  assert.deepEqual(
    back.map((entry) => entry.text ?? entry.type),
    ["oben", "branch", "in A"],
  );
  assert.deepEqual(back[1].branches[0].steps, []);
  // And in again: placeOf finds it where it went.
  const into = moveTargets(back, inA.id).find((target) => target.kind === "branch" && target.branch === 0);
  const again = moveStep(back, inA.id, into.to, into.index);
  assert.deepEqual(placeOf(again, inA.id), { holder: step.id, list: 0, index: 0, level: 1 });
});

test("a step branch goes only where it still stands at most one list deep", () => {
  const nested = split([branch("X", [split([branch("C"), branch("D")])]), branch("Y")]);
  const plain = split([branch("A"), branch("B")]);
  const holder = split([branch("H"), branch("I")]);
  const tree = [nested, plain, holder];
  // A step branch with one inside stays in the list of the workflow; one without goes one list deep.
  assert.deepEqual(moveTargets(tree, nested.id), []);
  assert.equal(moveTargets(tree, plain.id).filter((target) => target.to.holder === holder.id).length, 3);
  // Inside a list of a step branch, it goes into no step branch deeper.
  const inner = split([branch("E"), branch("F")]);
  const deep = [split([branch("A", [inner, split([branch("G"), branch("J")])]), branch("B")])];
  assert.deepEqual(
    moveTargets(deep, inner.id).map((target) => target.kind),
    ["branch", "otherwise", "around"],
  );
});

test("the history names where a step stands: its position in its list, the branch and the one around it", () => {
  const top = send();
  const inA = send();
  const inOther = send();
  const deep = send();
  const deepOther = send();
  const inner = split([branch("Eilig", [deep]), branch("Später")], [deepOther]);
  const outer = split([branch("Genehmigt", [send(), inA]), branch("", [inner])], [inOther]);
  const tree = [top, outer];
  assert.deepEqual(locateStep(tree, top.id), { step: top, position: 1, within: null });
  const inGenehmigt = { kind: "branch", holder: outer.id, name: "Genehmigt", position: 1, around: null };
  assert.deepEqual(locateStep(tree, inA.id), { step: inA, position: 2, within: inGenehmigt });
  assert.deepEqual(locateStep(tree, inOther.id), {
    step: inOther,
    position: 1,
    within: { kind: "otherwise", holder: outer.id, around: null },
  });
  // A step inside a branch inside a branch: two step branches may both have a branch of the same name.
  const inSecond = { kind: "branch", holder: outer.id, name: "", position: 2, around: null };
  assert.deepEqual(locateStep(tree, deep.id), {
    step: deep,
    position: 1,
    within: { kind: "branch", holder: inner.id, name: "Eilig", position: 1, around: inSecond },
  });
  assert.deepEqual(locateStep(tree, deepOther.id), {
    step: deepOther,
    position: 1,
    within: { kind: "otherwise", holder: inner.id, around: inSecond },
  });
  assert.equal(locateStep(tree, id()), null);
});

const WITHIN = {
  branch: ({ name }) => `in „${name}“`,
  numbered: ({ position }) => `in Zweig ${position}`,
  otherwise: "in Sonst",
  around: ({ within, outer }) => `${within} ${outer}`,
};

test("the history says in which branch a step stands, with the one around it, by the name the run took", () => {
  const deep = send();
  const deepOther = send();
  const inner = split([branch("Eilig", [deep]), branch("Später")], [deepOther]);
  const outer = split([branch("Genehmigt", [send()]), branch("", [inner])]);
  const tree = [outer];
  const where = (step, ways = new Map()) => withinText(WITHIN, locateStep(tree, step.id).within, ways);
  // Two step branches both have a first branch; the one around tells them apart, an unnamed one by its position.
  assert.equal(where(deep), "in „Eilig“ in Zweig 2");
  assert.equal(where(deepOther), "in Sonst in Zweig 2");
  assert.equal(withinText(WITHIN, null, new Map()), null);
  // Renamed since: each step branch's way names its branch as it was when the run took it.
  const ways = runWays([
    {
      stepId: outer.id,
      type: "branch",
      outcome: "succeeded",
      at: "",
      branch: { kind: "branch", index: 1, name: "Abgelehnt" },
    },
    {
      stepId: inner.id,
      type: "branch",
      outcome: "succeeded",
      at: "",
      branch: { kind: "branch", index: 0, name: "Dringend" },
    },
    { stepId: deep.id, type: "send_message", outcome: "succeeded", at: "" },
  ]);
  assert.deepEqual([...ways.keys()], [outer.id, inner.id]);
  assert.equal(where(deep, ways), "in „Dringend“ in „Abgelehnt“");
  // A way that is not this branch, or a pod of an earlier release without a name, leaves the name it has now.
  const otherWay = runWays([
    { stepId: inner.id, type: "branch", outcome: "succeeded", at: "", branch: { kind: "otherwise" } },
  ]);
  assert.equal(where(deep, otherWay), "in „Eilig“ in Zweig 2");
  const unnamed = runWays([
    { stepId: inner.id, type: "branch", outcome: "succeeded", at: "", branch: { kind: "branch", index: 0 } },
  ]);
  assert.equal(where(deep, unnamed), "in „Eilig“ in Zweig 2");
});

const WORDS = {
  operators: { equals: "ist gleich", is: "ist", is_not: "ist nicht", is_empty: "ist leer" },
  comparison: {
    plain: ({ variable, operator }) => `${variable} ${operator}`,
    value: ({ variable, operator, value }) => `${variable} ${operator} ${value}`,
  },
  text: ({ value }) => `„${value}“`,
  channel: ({ name }) => `#${name}`,
  someChannel: "ein Channel",
  someMember: "ein Mitglied",
  someVariable: "eine Variable",
  all: ({ comparisons }) => `Wenn ${comparisons}`,
  list: (items) => items.join(" und "),
  none: "Keine Bedingung",
};
const LABELS = {
  variables: { "trigger.member": "Wer gestartet hat" },
  stepVariables: { button: ({ key }) => `Button (${key})`, member: ({ key }) => `Wer (${key})` },
};
const NAMES = { channel: () => null, member: (memberId) => (memberId === "ben" ? "Ben" : null) };

test("the line under the name of a branch says what it compares", () => {
  const available = [
    { name: "trigger.member", type: "member" },
    { name: "trigger.channel", type: "channel" },
    { name: "steps.choice.button", type: "text" },
  ];
  const summary = (conditions) => comparisonsSummary(conditions, available, WORDS, LABELS, NAMES);
  assert.equal(
    summary([{ variable: "steps.choice.button", operator: "equals", value: "Genehmigen" }]),
    "Wenn Button (choice) ist gleich „Genehmigen“",
  );
  assert.equal(
    summary([
      { variable: "trigger.member", operator: "is", memberId: "ben" },
      { variable: "", operator: "is_empty" },
    ]),
    "Wenn Wer gestartet hat ist Ben und eine Variable ist leer",
  );
  // A new branch compares who started the run before anybody is chosen.
  assert.equal(
    summary([
      { variable: "trigger.member", operator: "is" },
      { variable: "trigger.channel", operator: "is_not" },
    ]),
    "Wenn Wer gestartet hat ist ein Mitglied und trigger.channel ist nicht ein Channel",
  );
  assert.equal(
    summary(newStep("branch", id(), [], available).branches[0].conditions),
    "Wenn Wer gestartet hat ist ein Mitglied",
  );
  assert.equal(summary([]), "Keine Bedingung");
});

test("a step branch's summary counts its branches", () => {
  const texts = {
    sendMessage: {},
    sendButtons: {},
    other: { branch: ({ count }) => `Verzweigen in ${count}` },
    variables: {},
    stepVariables: LABELS.stepVariables,
  };
  assert.equal(stepSummary(split([branch("A"), branch("B"), branch("C")]), texts, NAMES), "Verzweigen in 3");
});

test("a web request inside a branch counts toward the limit, and a placeholder of its call is marked where it is not available", () => {
  const request = (text = "") => ({
    id: id(),
    type: "web_request",
    key: "",
    url: "",
    data: [{ key: "m", text }],
    outputs: [],
  });
  const calls = Array.from({ length: LIMITS.webRequestStepsPerWorkflow }, () => request());
  const six = [split([branch("A", calls), branch("B")], [request()])];
  assert.ok(fields(draftProblems(draft(six), false)).includes("steps: too_long"));
  const five = [split([branch("A", calls.slice(1)), branch("B")], [request()])];
  assert.ok(!fields(draftProblems(draft(five), false)).includes("steps: too_long"));
  // Moved before the buttons whose choice it sends out.
  const uses = request("{{steps.choice.button}}");
  assert.deepEqual(misplacedVariables(MANUAL, [uses, ask("choice")], uses), [
    { field: ".data[0].text", name: "steps.choice.button" },
  ]);
});
