import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { compileMessages } from "../../scripts/messages.ts";
import { findText, textAround, textAt, textWith } from "../../src/lib/texts.ts";
import * as format from "../../src/messages/format.ts";

// The texts of a language as the page gets them, without the file in between.
function load(files, language) {
  const code = stripTypeScriptTypes(compileMessages(files)[language])
    .replace(/^import .*$/gm, "")
    .replace(/^export /gm, "");
  return new Function(...Object.keys(format), `${code}\nreturn messages;`)(...Object.values(format));
}

// German has to be complete, so a test about another language says the same in both.
const withSource = (source, others = {}) => ({ en: source, de: source, ...others });

const problems = (files) => {
  try {
    compileMessages(files);
  } catch (error) {
    return error.message.split("\n");
  }
  return [];
};

test("a text without placeholders is a string, one with them a function", () => {
  const texts = load(withSource({ saved: { title: "Saved", by: "By {name}, {name}" } }), "en");
  assert.equal(texts.saved.title, "Saved");
  assert.equal(texts.saved.by({ name: "Ada" }), "By Ada, Ada");
});

test("numbers and plural forms follow the language", () => {
  const files = {
    en: { a: "{n, plural, =0 {none} one {# day} other {# days}}", b: "At most {n, number}" },
    de: { a: "{n, plural, =0 {keine} one {# Tag} other {# Tage}}", b: "Höchstens {n}" },
    pl: { a: "{n, plural, =0 {brak} one {# dzień} few {# dni} many {# dni!} other {# dnia}}" },
  };
  const all = (language) => [0, 1, 2, 5, 22, 1204].map((n) => load(files, language).a({ n }));
  assert.deepEqual(all("en"), ["none", "1 day", "2 days", "5 days", "22 days", "1,204 days"]);
  assert.deepEqual(all("de"), ["keine", "1 Tag", "2 Tage", "5 Tage", "22 Tage", "1.204 Tage"]);
  assert.deepEqual(all("pl"), ["brak", "1 dzień", "2 dni", "5 dni!", "22 dni", "1204 dni"]);
  // A translator who writes the plain name of a number gets the number as the language writes it.
  assert.equal(load(files, "de").b({ n: 1204 }), "Höchstens 1.204");
});

test("cases, ordinals and placeholders inside of them", () => {
  const files = {
    en: {
      by: "{who, select, you {You, {name}} other {{name}}} came {n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}",
    },
    de: { by: "{who, select, you {Du, {name}} other {{name}}} kam als {n, selectordinal, other {#.}}" },
  };
  const said = (language, who, n) => load(files, language).by({ who, name: "Ada", n });
  assert.equal(said("en", "you", 2), "You, Ada came 2nd");
  assert.equal(said("en", "other", 11), "Ada came 11th");
  assert.equal(said("de", "you", 2), "Du, Ada kam als 2.");
  // A case the translation leaves out is `other`, also where every object has something of that name.
  const source = { a: "{k, select, constructor {C} other {O}}" };
  assert.equal(
    load(withSource(source, { fr: { a: "{k, select, other {Autre}}" } }), "fr").a({ k: "constructor" }),
    "Autre",
  );
});

test("the types come from the English text", () => {
  const code = compileMessages(
    withSource({ a: "{name} {n, number} {kind, select, bot {b} other {o}}", b: "{n} {n, plural, one {#} other {#}}" }),
  ).en;
  assert.match(code, /a: \(v: \{ name: string; n: number; kind: "bot" \| "other" \}\)/);
  assert.match(code, /b: \(v: \{ n: number \}\)/);
});

test("a language may be incomplete and then shows English, with its plural forms and numbers", () => {
  const files = withSource(
    { a: "Saved", b: "{n, plural, one {# day} other {# days}}", c: { d: "Done" } },
    { pl: { b: "", c: { d: "Gotowe", old: "Stare" } } },
  );
  const texts = load(files, "pl");
  assert.deepEqual(
    [texts.a, texts.b({ n: 1 }), texts.b({ n: 22 }), texts.c.d],
    ["Saved", "1 day", "22 days", "Gotowe"],
  );
  assert.equal(texts.b({ n: 12000 }), "12,000 days");
  assert.equal(texts.c.old, undefined);
});

test("German is complete and has nothing else", () => {
  assert.deepEqual(problems({ en: { a: "A", b: "B" }, de: { b: "", c: "C" } }), [
    "de.json: a is missing",
    "de.json: b is missing",
    "de.json: c is not in en.json",
  ]);
});

test("a translation takes the placeholders of the source, all of them and in the same way", () => {
  const source = { a: "{name} {n, number} {kind, select, bot {b} other {o}}" };
  const problem = (a) => problems(withSource(source, { fr: { a } }))[0];
  assert.equal(problem("{name} {n} {kind, select, other {o}}"), undefined);
  assert.match(problem("{name} {n, number}"), /^fr\.json: a lacks the placeholder \{kind\}$/);
  assert.match(problem("{name} {n} {kind}"), /shows \{kind\} itself, which only selects between cases/);
  assert.match(problem("{name} {n} {kind, select, bot {{kind}} other {o}}"), /shows \{kind\} itself/);
  assert.match(problem("{name} {n} {nom} {kind}"), /has the placeholder \{nom\}, which the English text does not have/);
  assert.match(problem("{name, number} {n} {kind}"), /uses \{name\} as a number/);
  assert.match(problem("{name} {n} {kind, select, robot {r} other {o}}"), /selects \{kind\} by "robot"/);
  assert.match(problem("{name, select, other {o}} {n} {kind}"), /selects \{name\} by "other"/);
});

test("a translation has the plural forms of its language", () => {
  const source = { a: "{n, plural, one {# day} other {# days}}" };
  const problem = (language, a) => problems(withSource(source, { [language]: { a } }))[0];
  assert.match(
    problem("pl", "{n, plural, one {# dzień} other {# dni}}"),
    /lacks the plural form "many", "few" of \{n\}/,
  );
  assert.equal(problem("ja", "{n, plural, other {#日}}"), undefined);
  assert.match(problem("fr", "{n, plural, zero {rien} one {# jour} other {# jours}}"), /has the plural form "zero"/);
  // French has a form for millions, which falls back to `other`.
  assert.equal(problem("fr", "{n, plural, one {# jour} other {# jours}}"), undefined);
});

test("what cannot be read is refused, with language and key", () => {
  const problem = (a) => problems({ en: { x: { a } }, de: {} })[0];
  assert.match(problem("{n"), /^en\.json: x\.a is no valid ICU message \(EXPECT_ARGUMENT_CLOSING_BRACE\)$/);
  assert.match(problem("{n, plural, one {#}}"), /MISSING_OTHER_CLAUSE/);
  assert.match(problem("{d, date, medium}"), /which the generator does not know/);
  assert.match(problem("{n, number, ::percent}"), /which the generator does not know/);
  assert.match(problem("{n, plural, offset:1 one {#} other {#}}"), /which the generator does not know/);
  assert.match(problem("{0}"), /needs a name/);
  assert.match(problem("{n, number} {n, select, other {o}}"), /as a number and as a case/);
  assert.match(problem("{n} {n, select, a {A} other {o}}"), /shows \{n\} itself/);
  assert.match(problem("{n, select, __proto__ {A} other {o}}"), /has a case of \{n\} whose name is no word/);
  assert.match(problem(""), /is empty/);
  assert.match(problem(["a"]), /x\.a is neither a text nor a group/);
  assert.match(problem(null), /^en\.json: x\.a is neither a text nor a group/);
  assert.match(problems({ en: { "a.b": "A" }, de: {} })[0], /has a key with something else/);
  assert.match(problems(withSource({ a: "A" }, { zh_Hant: {} }))[0], /^zh_Hant\.json: is not named after a language/);
  assert.match(problems(withSource({ a: "A" }, { "not a language": {} }))[0], /is not named after a language/);
});

test("an apostrophe does not swallow a placeholder", () => {
  const problem = (a) => problems(withSource({ a: "{name} {n, plural, one {#} other {#}}" }, { fr: { a } }))[0];
  assert.match(problem("l'{name} et l'{name} {n}"), /has a straight apostrophe right before a placeholder/);
  assert.match(problem("{name} {n, plural, one {moins d'# jusqu'à} other {#}}"), /has a straight apostrophe/);
  assert.equal(problem("l’{name} l''{name} aujourd'hui {n, plural, one {'#'{name} #} other {#}}"), undefined);
});

test("a text stays a text, whatever stands in it", () => {
  const nasty = "\"); alert(1); (\" $'{name}' ` \\ '{name}' #\n\u2028 </script> it's";
  const files = withSource({ a: "A", b: "{name}" }, { fr: { a: nasty, b: `${nasty} {name}` } });
  const read = nasty.replaceAll("'{", "{").replaceAll("}'", "}");
  const texts = load(files, "fr");
  assert.equal(texts.a, read);
  assert.equal(texts.b({ name: "Ada" }), `${read} Ada`);
});

test("a text that names no value is shown as it is, one that does takes it", () => {
  const { problems } = load(withSource({ problems: { empty: "Enter a name.", long: "At most {max, number}." } }), "en");
  assert.equal(textWith(problems.empty, { max: 80 }), "Enter a name.");
  assert.equal(textWith(problems.long, { max: 80 }), "At most 80.");
});

test("an identifier of the API leads to its text, over dots and colons", () => {
  const texts = load(
    withSource({
      role: { created: "{actor} created a role", updated: { plain: "Changed", fields: "Changed: {fields}" } },
      messages: { read: "Read messages" },
      name: "Name",
    }),
    "en",
  );
  assert.equal(textAt(texts, "name"), "Name");
  assert.equal(textAt(texts, "role.created")({ actor: "Ada" }), "Ada created a role");
  assert.equal(textAt(texts, "role.updated").plain, "Changed");
  assert.equal(textAt(texts, "messages:read"), "Read messages");
});

test("an identifier a later server added has no text, whatever every object has under that name", () => {
  const texts = load(withSource({ settings: { icon: "Icon" }, name: "Name", by: "By {name}" }), "en");
  assert.equal(findText(texts, "settings.icon"), "Icon");
  for (const id of ["", "settings", "settings.other", "other.icon", "name.length", "by", "constructor.name"]) {
    assert.equal(findText(texts, id), undefined, id);
  }
});

test("a sentence around a picture says what stands before and after it", () => {
  const files = { en: { reacted: "reacted with {emoji}" }, de: { reacted: "hat mit {emoji} reagiert" } };
  const around = (language) => textAround((emoji) => load(files, language).reacted({ emoji }));
  assert.deepEqual(around("en"), ["reacted with ", ""]);
  assert.deepEqual(around("de"), ["hat mit ", " reagiert"]);
});
