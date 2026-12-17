import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS, STEP_KEY_MAX_LENGTH } from "../../src/constants/limits.ts";
import {
  answerOf,
  answerProblems,
  answersBody,
  answersChanged,
  emptyAnswers,
  formProblems,
  isDay,
  isFieldKey,
  proposedFieldKey,
  repeatsOption,
  withFieldType,
} from "../../src/lib/workflow-forms.ts";

// The same cases as the server's (apps/server/internal/chat/forms_test.go): the client is never stricter.

function text(key, label) {
  return { key, label, type: "text" };
}

function pick(...options) {
  return { key: "size", label: "Size", type: "select", options };
}

function problemsOf(title, intro, fields, complete) {
  const problems = [];
  formProblems({ title, intro, fields }, "f", complete, (field, code) => problems.push(`${field}: ${code}`));
  return problems.join(" ");
}

test("a form is checked as the server checks it, a draft only for what is wrong already", () => {
  const many = Array.from({ length: LIMITS.formFields + 1 }, (_, i) => text(`f${"x".repeat(i)}`, "Field"));
  const options = Array.from({ length: LIMITS.formOptionsMax + 1 }, (_, i) => `Option ${"x".repeat(i)}`);
  const cases = {
    fine: ["Trip", "", [text("where", "Where"), pick("S", "M")], true, ""],
    "every type": [
      "Trip",
      "Tell us",
      [
        text("a", "A"),
        { key: "b", label: "B", type: "long_text" },
        pick("S", "M"),
        { key: "c", label: "C", type: "checkbox" },
        { key: "d", label: "D", type: "date" },
        { key: "e", label: "E", type: "member" },
        { key: "f", label: "F", type: "channel" },
      ],
      true,
      "",
    ],
    "no title": [" ", "", [text("a", "A")], true, "f.title: required"],
    "a long title": ["x".repeat(LIMITS.formTitleLength + 1), "", [text("a", "A")], true, "f.title: too_long"],
    "a long intro": ["Trip", "x".repeat(LIMITS.formIntroLength + 1), [text("a", "A")], true, "f.intro: too_long"],
    "no field": ["Trip", "", [], true, "f.fields: required"],
    "too many fields": ["Trip", "", many, true, "f.fields: too_long"],
    "no key": ["Trip", "", [text("", "A")], true, "f.fields[0].key: required"],
    "a key spelled wrong": ["Trip", "", [text("Where", "A")], true, "f.fields[0].key: invalid"],
    "a long key": ["Trip", "", [text(`a${"x".repeat(STEP_KEY_MAX_LENGTH)}`, "A")], true, "f.fields[0].key: too_long"],
    "the key of the filler": ["Trip", "", [text("member", "A")], true, "f.fields[0].key: invalid"],
    "a key twice": ["Trip", "", [text("a", "A"), text("a", "B")], true, "f.fields[1].key: invalid"],
    "no label": ["Trip", "", [text("a", " ")], true, "f.fields[0].label: required"],
    "a long label": [
      "Trip",
      "",
      [text("a", "x".repeat(LIMITS.formLabelLength + 1))],
      true,
      "f.fields[0].label: too_long",
    ],
    "a long hint": [
      "Trip",
      "",
      [{ ...text("a", "A"), hint: "x".repeat(LIMITS.formHintLength + 1) }],
      true,
      "f.fields[0].hint: too_long",
    ],
    "a type": ["Trip", "", [{ key: "a", label: "A", type: "colour" }], true, "f.fields[0].type: invalid"],
    "options of a text": [
      "Trip",
      "",
      [{ ...text("a", "A"), options: ["S", "M"] }],
      true,
      "f.fields[0].options: not_allowed",
    ],
    "a select without any": ["Trip", "", [pick()], true, "f.fields[0].options: required"],
    "a select with one": ["Trip", "", [pick("S")], true, "f.fields[0].options: too_short"],
    "too many options": ["Trip", "", [pick(...options)], true, "f.fields[0].options: too_long"],
    "an empty option": ["Trip", "", [pick("S", " ")], true, "f.fields[0].options[1]: required"],
    "a long option": [
      "Trip",
      "",
      [pick("S", "x".repeat(LIMITS.formOptionLength + 1))],
      true,
      "f.fields[0].options[1]: too_long",
    ],
    "an option twice": ["Trip", "", [pick("S", "S ")], true, "f.fields[0].options[1]: invalid"],
    "a draft without all": ["", "", [{ key: "", label: "", type: "select" }], false, ""],
    "a draft spelled wrong": ["", "", [text("Where", "")], false, "f.fields[0].key: invalid"],
    "a draft with one option": ["", "", [pick("S")], false, ""],
  };
  for (const [name, [title, intro, fields, complete, want]] of Object.entries(cases)) {
    assert.equal(problemsOf(title, intro, fields, complete), want, name);
  }
});

const MEMBER = "00000000-0000-0000-0000-00000000000a";
const CHANNEL = "00000000-0000-0000-0000-00000000000b";

function field(key, type, required) {
  return { key, label: key, type, required, ...(type === "select" ? { options: ["S", "M"] } : {}) };
}

const FORM = {
  title: "Trip",
  intro: "",
  fields: [
    field("text", "text", false),
    field("long", "long_text", false),
    field("size", "select", false),
    field("ok", "checkbox", false),
    field("day", "date", false),
    field("who", "member", false),
    field("where", "channel", false),
  ],
};
const REQUIRED = { ...FORM, fields: FORM.fields.map((entry) => ({ ...entry, required: true })) };

test("the answers fit the form as the server checks them, whether it opens at the start or comes in a message", () => {
  const cases = {
    nothing: [FORM, {}, ""],
    everything: [
      FORM,
      {
        text: " Rome ",
        long: "Line\nline",
        size: " M",
        ok: "yes",
        day: "2026-12-24",
        who: MEMBER,
        where: CHANNEL,
      },
      "",
    ],
    "a key the form does not have": [FORM, { other: "x" }, "answers: invalid"],
    "a long text": [FORM, { text: "x".repeat(LIMITS.formTextLength + 1) }, "answers.text: too_long"],
    "two lines in a text": [FORM, { text: "a\nb" }, "answers.text: invalid"],
    "a long long text": [FORM, { long: "x".repeat(LIMITS.formLongTextLength + 1) }, "answers.long: too_long"],
    "an option the select lacks": [FORM, { size: "L" }, "answers.size: invalid"],
    "a checkbox": [FORM, { ok: "true" }, "answers.ok: invalid"],
    "a day that does not exist": [FORM, { day: "2026-02-30" }, "answers.day: invalid"],
    "a day written otherwise": [FORM, { day: "24.12.2026" }, "answers.day: invalid"],
    "a day without its zero": [FORM, { day: "2026-1-02" }, "answers.day: invalid"],
    "other spellings of an ID": [FORM, { who: `urn:uuid:${MEMBER}`, where: CHANNEL.replaceAll("-", "") }, ""],
    "an ID in braces": [FORM, { who: `{${MEMBER}}`, where: CHANNEL.toUpperCase() }, ""],
    "an ID with a dash too many": [FORM, { who: `${MEMBER}-` }, "answers.who: invalid"],
    "no member": [FORM, { who: "ann" }, "answers.who: invalid"],
    "the nil member": [FORM, { who: "00000000-0000-0000-0000-000000000000" }, "answers.who: invalid"],
    "no channel": [FORM, { where: "#general" }, "answers.where: invalid"],
    "required and missing": [
      REQUIRED,
      { text: " " },
      "answers.text: required answers.long: required answers.size: required answers.ok: required " +
        "answers.day: required answers.who: required answers.where: required",
    ],
    "a required checkbox not ticked": [
      REQUIRED,
      { text: "a", long: "b", size: "S", ok: "no", day: "2026-12-24", who: MEMBER, where: CHANNEL },
      "answers.ok: required",
    ],
  };
  for (const [name, [form, answers, want]] of Object.entries(cases)) {
    const got = answerProblems(form, answers)
      .map((problem) => `${problem.field}: ${problem.code}`)
      .join(" ");
    assert.equal(got, want, name);
  }
});

test("a field keyed as a property every object inherits is answered like any other", () => {
  const form = {
    title: "Trip",
    intro: "",
    fields: [{ key: "constructor", label: "Who", type: "member", required: true }],
  };
  assert.deepEqual(answerProblems(form, {}), [{ field: "answers.constructor", code: "required" }]);
  assert.equal(answerOf({}, "constructor"), "");
  assert.equal(answersChanged(form, {}), false);
  assert.deepEqual(answersBody(form, {}), {});
  assert.deepEqual(answersBody(form, { constructor: MEMBER }), { constructor: MEMBER });
});

test("a field a later version added is no field anybody answers here", () => {
  const later = { title: "Trip", intro: "", fields: [{ key: "rate", label: "Rate", type: "stars", required: false }] };
  assert.deepEqual(answerProblems(later, {}), [{ field: "answers.rate", code: "invalid" }]);
});

test("an option repeats an earlier one as the server compares them, trimmed, and an empty one repeats nothing", () => {
  const options = ["Pasta", " Pasta ", "Suppe", "", " "];
  assert.deepEqual(
    options.map((_, index) => repeatsOption(options, index)),
    [false, true, false, false, false],
  );
});

test("a day exists or is no day", () => {
  assert.equal(isDay("2026-12-24"), true);
  assert.equal(isDay("2028-02-29"), true);
  assert.equal(isDay("2026-02-29"), false);
  assert.equal(isDay("2026-13-01"), false);
  // The server takes every year with four digits, also the first hundred.
  assert.equal(isDay("0026-12-24"), true);
  assert.equal(isDay("0000-02-29"), true);
  assert.equal(isDay("0100-02-29"), false);
  assert.equal(isDay(""), false);
});

test("the key of a field is spelled as a step's and never names the filler", () => {
  assert.equal(isFieldKey("topic"), true);
  assert.equal(isFieldKey("topic_2"), true);
  assert.equal(isFieldKey("member"), false);
  assert.equal(isFieldKey("Topic"), false);
  assert.equal(isFieldKey("2topic"), false);
  assert.equal(proposedFieldKey([]), "answer");
  assert.equal(proposedFieldKey([{ key: "answer" }, { key: "answer_2" }]), "answer_3");
});

test("the dialog starts empty, asks before closing what was typed, and sends only what was answered", () => {
  const empty = emptyAnswers(FORM);
  assert.deepEqual(empty, { text: "", long: "", size: "", ok: "no", day: "", who: "", where: "" });
  assert.equal(answersChanged(FORM, empty), false);
  assert.equal(answersChanged(FORM, { ...empty, ok: "yes" }), true);
  assert.equal(answersChanged(FORM, { ...empty, text: "R" }), true);
  assert.deepEqual(answersBody(FORM, empty), {});
  assert.deepEqual(answersBody(FORM, { ...empty, text: " Rome ", ok: "yes", who: MEMBER, long: "  " }), {
    text: " Rome ",
    ok: "yes",
    who: MEMBER,
  });
});

test("another type keeps what still fits: a select starts with two options to name, the others have none", () => {
  const plain = { key: "a", label: "A", hint: "", type: "text", required: true };
  assert.equal(withFieldType(plain, "text"), plain);
  assert.deepEqual(withFieldType(plain, "select"), { ...plain, type: "select", options: ["", ""] });
  const select = { ...plain, type: "select", options: ["S", "M"] };
  assert.deepEqual(withFieldType(select, "date"), { ...plain, type: "date" });
  assert.deepEqual(withFieldType({ ...select, type: "text" }, "select"), select);
});
