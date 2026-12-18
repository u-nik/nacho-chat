import assert from "node:assert/strict";
import test from "node:test";
import {
  comparedWith,
  comparisonProblems,
  isCompared,
  newComparison,
  operatorsFor,
  typeOf,
  withOperator,
  withVariable,
} from "../../src/lib/comparisons.ts";

const MEMBER = "00000000-0000-4000-8000-0000000000d1";
const CHANNEL = "00000000-0000-4000-8000-0000000000c1";
const AVAILABLE = [
  { name: "trigger.member", type: "member" },
  { name: "trigger.message.text", type: "text" },
  { name: "trigger.channel", type: "channel" },
  { name: "trigger.time", type: "time" },
  { name: "workflow.name", type: "text" },
];

function problems(comparison, complete, available = AVAILABLE) {
  const found = [];
  comparisonProblems(comparison, "c", available, complete, (field, code) => found.push(`${field}: ${code}`));
  return found;
}

test("the type of a variable decides its comparisons; a time is compared with nothing", () => {
  assert.deepEqual(operatorsFor("text"), [
    "equals",
    "not_equals",
    "contains",
    "not_contains",
    "starts_with",
    "ends_with",
    "is_empty",
    "is_not_empty",
  ]);
  assert.deepEqual(operatorsFor("member"), ["is", "is_not"]);
  assert.deepEqual(operatorsFor("channel"), ["is", "is_not"]);
  assert.equal(isCompared("time"), false);
  assert.equal(typeOf("trigger.time", AVAILABLE), null);
  assert.equal(typeOf("trigger.emoji", AVAILABLE), null);
  assert.equal(typeOf("trigger.channel", AVAILABLE), "channel");
});

test("what a comparison compares with: a text, the member or the channel by the variable, or nothing", () => {
  for (const operator of ["equals", "not_equals", "contains", "not_contains", "starts_with", "ends_with"]) {
    assert.equal(comparedWith(operator, "text"), "text", operator);
  }
  assert.equal(comparedWith("is_empty", "text"), "nothing");
  assert.equal(comparedWith("is_not_empty", "text"), "nothing");
  assert.equal(comparedWith("is", "member"), "member");
  assert.equal(comparedWith("is_not", "channel"), "channel");
});

test("a new comparison starts with the first variable that is compared with something", () => {
  assert.deepEqual(newComparison(AVAILABLE), { variable: "trigger.member", operator: "is" });
  assert.deepEqual(newComparison([{ name: "trigger.time", type: "time" }, AVAILABLE[1]]), {
    variable: "trigger.message.text",
    operator: "equals",
  });
  assert.deepEqual(newComparison([]), { variable: "", operator: "equals" });
});

test("another variable keeps the comparison where its type has it, another comparison what still fits", () => {
  const text = { variable: "trigger.message.text", operator: "contains", value: "urgent" };
  assert.deepEqual(withVariable(text, "workflow.name", AVAILABLE), { ...text, variable: "workflow.name" });
  assert.deepEqual(withVariable(text, "trigger.member", AVAILABLE), { variable: "trigger.member", operator: "is" });
  const member = { variable: "trigger.member", operator: "is", memberId: MEMBER };
  // A member and a channel have the same comparisons, but not the same values.
  assert.deepEqual(withVariable(member, "trigger.channel", AVAILABLE), { variable: "trigger.channel", operator: "is" });
  assert.deepEqual(withOperator(member, "is_not", AVAILABLE), { ...member, operator: "is_not" });
  assert.deepEqual(withOperator(text, "is_empty", AVAILABLE), {
    variable: "trigger.message.text",
    operator: "is_empty",
  });
  assert.deepEqual(withOperator({ variable: "workflow.name", operator: "is_empty" }, "ends_with", AVAILABLE), {
    variable: "workflow.name",
    operator: "ends_with",
  });
});

test("a draft may leave a comparison incomplete; publishing wants its variable and what it compares with", () => {
  assert.deepEqual(problems({ variable: "", operator: "equals" }, false), []);
  assert.deepEqual(problems({ variable: "steps.form.answer", operator: "contains", value: "x" }, false), []);
  assert.deepEqual(problems({ variable: "", operator: "equals" }, true), ["c.variable: required", "c.value: required"]);
  assert.deepEqual(problems({ variable: "workflow.name", operator: "equals", value: " " }, true), [
    "c.value: required",
  ]);
  assert.deepEqual(problems({ variable: "trigger.member", operator: "is" }, true), ["c.memberId: required"]);
  assert.deepEqual(problems({ variable: "trigger.channel", operator: "is_not" }, true), ["c.conversationId: required"]);
  assert.deepEqual(problems({ variable: "workflow.name", operator: "is_empty" }, true), []);
  assert.deepEqual(problems({ variable: "trigger.member", operator: "is", memberId: MEMBER }, true), []);
  assert.deepEqual(problems({ variable: "trigger.channel", operator: "is", conversationId: CHANNEL }, true), []);
});

test("a comparison the variable does not have, and a field the comparison does not take, are refused", () => {
  assert.deepEqual(problems({ variable: "trigger.time", operator: "is_empty" }, true), ["c.variable: invalid"]);
  assert.deepEqual(problems({ variable: "trigger.member", operator: "contains", value: "ada" }, true), [
    "c.operator: invalid",
  ]);
  assert.deepEqual(problems({ variable: "workflow.name", operator: "matches" }, false), ["c.operator: invalid"]);
  assert.deepEqual(problems({ variable: "workflow.name", operator: "is_empty", value: "x" }, false), [
    "c.value: not_allowed",
  ]);
  assert.deepEqual(problems({ variable: "trigger.member", operator: "is", conversationId: CHANNEL }, false), [
    "c.conversationId: not_allowed",
  ]);
  assert.deepEqual(problems({ variable: "workflow.name", operator: "equals", value: "x", memberId: MEMBER }, false), [
    "c.memberId: not_allowed",
  ]);
  // In a draft whose variable says nothing yet, either a member or a channel is taken, as the server does.
  assert.deepEqual(problems({ variable: "steps.form.who", operator: "is", conversationId: CHANNEL }, false), []);
});

test("a text is at most 200 characters, counted as the server counts", () => {
  const long = "😀".repeat(200);
  assert.deepEqual(problems({ variable: "workflow.name", operator: "equals", value: long }, true), []);
  assert.deepEqual(problems({ variable: "workflow.name", operator: "equals", value: `${long}x` }, false), [
    "c.value: too_long",
  ]);
});
