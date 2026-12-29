import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

// The server reads its texts in the same format and is held to the same examples (internal/locale).
const examples = JSON.parse(
  readFileSync(new URL("../../../server/internal/locale/testdata/messages.json", import.meta.url), "utf8"),
);

for (const { name, files, says } of examples.shown) {
  test(name, () => {
    for (const [language, key, args, text] of says) {
      const said = key.split(".").reduce((group, part) => group[part], load(withSource(files.en, files), language));
      assert.equal(typeof said === "function" ? said(args) : said, text, `${language}.json: ${key}`);
    }
  });
}

// Of a message that names what the parser says, the examples have the beginning.
for (const { name, files, problems: expected } of examples.refused) {
  test(`refused: ${name}`, () => {
    const found = problems(withSource(files.en, files)).sort();
    assert.equal(found.length, expected.length, found.join("\n"));
    for (const [at, beginning] of expected.toSorted().entries()) {
      assert.ok(found[at].startsWith(beginning), `${found[at]} instead of ${beginning}`);
    }
  });
}

test("a text without placeholders is a string, one with them a function", () => {
  const texts = load(withSource({ saved: { title: "Saved", by: "By {name}, {name}" } }), "en");
  assert.equal(texts.saved.title, "Saved");
  assert.equal(texts.saved.by({ name: "Ada" }), "By Ada, Ada");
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
