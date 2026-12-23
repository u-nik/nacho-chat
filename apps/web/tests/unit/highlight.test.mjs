import assert from "node:assert/strict";
import test from "node:test";
import { isStringOneByteRepresentation } from "node:v8";
import { HIGHLIGHT_LENGTH_MAX, HIGHLIGHT_LINE_MAX } from "../../src/constants/chat.ts";
import { CODE_LANGUAGES } from "../../src/lib/code-language.ts";
import { addLanguage, highlightCode, narrowed } from "../../src/lib/highlight.ts";
import { loadLanguage } from "../../src/lib/highlight-languages.ts";
import { WebWorker } from "./support/web-worker.mjs";

function textOf(lines) {
  return lines.map((line) => line.tokens.map((token) => token.text).join("")).join("\n");
}

function colorsOf(lines) {
  return new Set(lines.flatMap((line) => line.tokens.map((token) => token.color)));
}

test("code becomes lines of pieces that together are the code again", async () => {
  addLanguage("typescript", await loadLanguage("typescript"));
  const code = 'const greeting = "hallo";\n\n// fertig\nreturn greeting;';
  const lines = highlightCode(code, "typescript");
  assert.equal(lines.length, 4);
  assert.equal(textOf(lines), code);
  // Every line and every piece can be found at its place in the text, the empty line too.
  assert.deepEqual(
    lines.map((line) => line.start),
    [0, 26, 27, 37],
  );
  const starts = lines.flatMap((line) => line.tokens.map((token) => token.start));
  assert.equal(new Set(starts).size, starts.length);
});

test("the colors are references to the theme, not fixed values", async () => {
  addLanguage("typescript", await loadLanguage("typescript"));
  const colors = colorsOf(highlightCode('const greeting = "hallo"; // Gruß', "typescript"));
  assert.ok(colors.has("var(--code-token-keyword)"), [...colors].join(", "));
  assert.ok(colors.has("var(--code-token-string-expression)"), [...colors].join(", "));
  assert.ok(colors.has("var(--code-token-comment)"), [...colors].join(", "));
  for (const color of colors) {
    assert.match(color ?? "var(--code-foreground)", /^var\(--code-[a-z-]+\)$/);
  }
});

test("a second language loads later without losing the first", async () => {
  addLanguage("typescript", await loadLanguage("typescript"));
  addLanguage("go", await loadLanguage("go"));
  assert.equal(textOf(highlightCode("package main\n\nfunc main() {}\n", "go")), "package main\n\nfunc main() {}\n");
  assert.equal(highlightCode("let a = 1;", "typescript").length, 1);
});

test("a line above the bound stays plain, the lines around it have their colors", async () => {
  addLanguage("typescript", await loadLanguage("typescript"));
  const long = `const a = "${"x".repeat(HIGHLIGHT_LINE_MAX)}";`;
  const code = `const b = 1;\n${long}\nconst c = 2;`;
  const lines = highlightCode(code, "typescript");
  assert.equal(textOf(lines), code);
  assert.deepEqual(lines[1], { start: 13, tokens: [{ start: 13, text: long, color: null }] });
  for (const line of [lines[0], lines[2]]) {
    assert.ok(colorsOf([line]).has("var(--code-token-keyword)"));
  }
});

test("a block above the bound stays plain as a whole", async () => {
  addLanguage("typescript", await loadLanguage("typescript"));
  const line = "const a = 1;\n";
  const most = line.repeat(Math.floor(HIGHLIGHT_LENGTH_MAX / line.length));
  assert.ok(colorsOf(highlightCode(most, "typescript")).has("var(--code-token-keyword)"));
  assert.equal(highlightCode(most + line, "typescript"), null);
});

test("a piece of a message with an emoji is stored like the same text on its own", () => {
  const code = 'const greeting = "hallo"; // ü';
  // As the parser cuts a block out of its message.
  const piece = `\u{1f64f} ${code}`.slice(3);
  assert.equal(isStringOneByteRepresentation(piece), false);
  assert.equal(isStringOneByteRepresentation(narrowed(piece)), true);
  assert.equal(narrowed(piece), code);
  // Everything else stays as it is, half an emoji too.
  for (const text of ["", "a \u2014 b", "\u{1f64f}", "\ud83d", 'a"\\\n\u2028b']) {
    assert.equal(narrowed(text), text);
  }
});

// What a line is made of to make the rules of a language try the same place again and again.
const PIECES = [
  ..."!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~ a1\t",
  ...["a ", "a.", "a,", "a(", "a<", "a{", "a:", "a=", "a::", "_a", "a_", "-a", "a~", "\\a", "a\\", "(_", "{#", "[["],
  ...["${", "#{", "{{", "$(", "$_", "/*", "*/", "<!--", "<a ", "<a b=", "=>", "&&", "||", '"a', '\\"', "**a", "[]("],
];
// The only one of them without a bound that helps: the time doubles with every few characters, and sixty of them
// already take seconds. Only the time limit holds here (highlight-runner.test.mjs).
const UNBOUNDED = { language: "css", piece: "a\\" };
// Far above what any of them takes, for a slow machine: on a fast one the slowest takes a few hundred milliseconds,
// and nearly all take less than 50.
const LINE_LIMIT_MS = 5000;

// Asks a worker of its own, which is terminated when it gets stuck: the test then says on what instead of hanging.
async function measure(languages) {
  const stuck = [];
  const worker = new WebWorker(new URL("../../src/lib/highlight-worker.ts", import.meta.url));
  const reply = () =>
    new Promise((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data);
      worker.onerror = (event) => reject(new Error(event.message));
    });
  try {
    await reply();
    for (const language of languages) {
      const learned = reply();
      worker.postMessage({ type: "language", language, wide: false, rules: await loadLanguage(language) });
      assert.equal((await learned).type, "ready", language);
      for (const piece of PIECES) {
        if (language === UNBOUNDED.language && piece === UNBOUNDED.piece) {
          continue;
        }
        const code = piece.repeat(HIGHLIGHT_LINE_MAX).slice(0, HIGHLIGHT_LINE_MAX - 1);
        const highlighted = reply();
        worker.postMessage({ type: "code", id: 1, code, language });
        let timer;
        const limit = new Promise((resolve) => {
          timer = setTimeout(resolve, LINE_LIMIT_MS, "stuck");
        });
        const answer = await Promise.race([highlighted, limit]);
        clearTimeout(timer);
        if (answer === "stuck") {
          stuck.push(`${language}: ${JSON.stringify(piece)}`);
          return stuck;
        }
        assert.equal(textOf(answer.lines), code, `${language}: ${JSON.stringify(piece)}`);
      }
    }
    return stuck;
  } finally {
    worker.terminate();
  }
}

test("in every language, a crafted line below the bound takes no longer than it may", async () => {
  const groups = [0, 1, 2, 3].map((group) => CODE_LANGUAGES.filter((_, index) => index % 4 === group));
  assert.deepEqual((await Promise.all(groups.map(measure))).flat(), []);
});
