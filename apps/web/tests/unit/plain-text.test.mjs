import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MARKDOWN_SYNC_LENGTH } from "../../src/constants/chat.ts";
import { knownCodeReader } from "../../src/lib/markdown-syntax.ts";
import { decodeMentions } from "../../src/lib/mentions.ts";
import { plainLine, unstructured } from "../../src/lib/plain-text.ts";

const MIA = "11111111-1111-4111-8111-111111111111";
const GROUP = "22222222-2222-4222-8222-222222222222";
const CHANNEL = "33333333-3333-4333-8333-333333333333";
const PARTY = "44444444-4444-4444-8444-444444444444";

const names = {
  member: (id) => (id === MIA ? "Mia Müller" : "unknown person"),
  group: (id) => (id === GROUP ? "design" : "unknown group"),
  channel: (id) => (id === CHANNEL ? "general" : "unknown channel"),
  emoji: [{ id: PARTY, name: "party" }],
};

const line = (body, limit = 200, formulas = true) =>
  plainLine(body, names, limit, formulas)
    .map((part) => (part.kind === "text" ? part.text : `[${part.emoji.name}]`))
    .join("");

test("names stand for mentions of people, groups, channels and everybody", () => {
  assert.equal(line(`<@${MIA}> see <#${CHANNEL}>`), "@Mia Müller see #general");
  assert.equal(line(`<@&${GROUP}> and <@channel>`), "@design and @channel");
});

test("whom or what nobody knows is said in words, never as an ID", () => {
  const other = "99999999-9999-4999-8999-999999999999";
  assert.equal(line(`<@${other}> <#${other}> <@&${other}>`), "@unknown person #unknown channel @unknown group");
});

test("an emoji of the Space is a piece of its own; one the message does not show stays text", () => {
  assert.deepEqual(plainLine(`Done <:${PARTY}>`, names, 200, true), [
    { kind: "text", text: "Done " },
    { kind: "emoji", emoji: { id: PARTY, name: "party" } },
  ]);
  const other = "99999999-9999-4999-8999-999999999999";
  assert.equal(line(`Done <:${other}>`), `Done <:${other}>`);
});

test("formatting goes, its text stays", () => {
  assert.equal(line("**Bold**, *italic*, ~~gone~~ and `code`"), "Bold, italic, gone and code");
  assert.equal(line("See [the plan](https://example.test/plan)"), "See the plan");
  assert.equal(line("> quoted\n\nanswer"), "quoted answer");
  assert.equal(line("- one\n- two\n  - three"), "one two three");
  assert.equal(line("```js\nconst a = 1;\nconst b = 2;\n```"), "const a = 1; const b = 2;");
});

test("a heading is its text, a table its cells and a formula its source", () => {
  assert.equal(line("# Plan **B**\nMore\n## Next"), "Plan B More Next");
  assert.equal(line("| a | b |\n|--|--|\n| 1 | **2** |"), "a b 1 2");
  // A cell the header has no column for is not in the message either.
  assert.equal(line("a | b\n--|--\n1 | 2 | 3\n4"), "a b 1 2 4");
  assert.equal(line("So $$E = mc^2$$ and\n$$\nx_1\n$$"), "So E = mc^2 and x_1");
  assert.equal(line(`$$<@${MIA}>$$`), `<@${MIA}>`);
});

test("without formulas, what stands between two dollar signs is a text like any other", () => {
  assert.equal(line("So $$E = **mc^2**$$ and\n$$\nx_1\n$$", 200, false), "So $$E = mc^2$$ and $$ x_1 $$");
  assert.equal(line(`$$<@${MIA}>$$`, 200, false), "$$@Mia Müller$$");
  assert.equal(line(`\`<@${MIA}>\``, 200, false), `<@${MIA}>`);
});

// The same cases as the server's (TestATextReadsInOneLine in linkpreview_test.go): it writes the text of notifications.
const cases = JSON.parse(
  readFileSync(new URL("../../../server/internal/linkpreview/testdata/unstructured.json", import.meta.url), "utf8"),
);
for (const { name, text, reads, formulas: only } of cases) {
  for (const formulas of only === undefined ? [true, false] : [only]) {
    test(`a stored text in one line, ${formulas ? "with" : "without"} formulas: ${name}`, () => {
      assert.equal(unstructured(text, formulas).split(/\s+/).filter(Boolean).join(" "), reads);
    });
  }
}

test("the end of a long text stays as it is", () => {
  const long = "word ".repeat(MARKDOWN_SYNC_LENGTH / 5);
  assert.equal(unstructured(`# a\n${long}\n# b`, true), `a\n${long}\n# b`);
});

test("in a list, a token in the code of a long text with a heading stays code", () => {
  const body = `# Plan\n\`<@${MIA}>\` is <@${MIA}> ${"word ".repeat(MARKDOWN_SYNC_LENGTH / 5)}`;
  const { text } = decodeMentions(
    unstructured(body, true),
    [{ id: MIA, name: "Mia" }],
    () => null,
    knownCodeReader(true),
  );
  assert.ok(text.startsWith(`Plan\n\`<@${MIA}>\` is @Mia word`), text.slice(0, 100));
});

test("a token in code is code", () => {
  assert.equal(line(`\`<@${MIA}>\``), `<@${MIA}>`);
});

test("line breaks and empty lines become one space", () => {
  assert.equal(line("first\nsecond\n\n\nthird"), "first second third");
  assert.equal(line("  \n"), "");
});

test("a long text is cut, and a very long one is read only as far as needed", () => {
  assert.equal(line("a".repeat(300), 10).length <= 11, true);
  assert.equal(line("word ".repeat(20_000), 20).length <= 21, true);
});
