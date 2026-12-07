import assert from "node:assert/strict";
import test from "node:test";
import { highlightCode } from "../../src/lib/highlight.ts";

test("code becomes lines of pieces that together are the code again", async () => {
  const code = 'const greeting = "hallo";\n\n// fertig\nreturn greeting;';
  const lines = await highlightCode(code, "typescript");
  assert.equal(lines.length, 4);
  assert.equal(lines.map((line) => line.tokens.map((token) => token.text).join("")).join("\n"), code);
  // Every line and every piece can be found at its place in the text, the empty line too.
  assert.deepEqual(
    lines.map((line) => line.start),
    [0, 26, 27, 37],
  );
  const starts = lines.flatMap((line) => line.tokens.map((token) => token.start));
  assert.equal(new Set(starts).size, starts.length);
});

test("the colors are references to the theme, not fixed values", async () => {
  const lines = await highlightCode('const greeting = "hallo"; // Gruß', "typescript");
  const colors = new Set(lines.flatMap((line) => line.tokens.map((token) => token.color)));
  assert.ok(colors.has("var(--code-token-keyword)"), [...colors].join(", "));
  assert.ok(colors.has("var(--code-token-string-expression)"), [...colors].join(", "));
  assert.ok(colors.has("var(--code-token-comment)"), [...colors].join(", "));
  for (const color of colors) {
    assert.match(color ?? "var(--code-foreground)", /^var\(--code-[a-z-]+\)$/);
  }
});

test("a second language loads later without losing the first", async () => {
  const go = await highlightCode("package main\n\nfunc main() {}\n", "go");
  assert.equal(
    go.map((line) => line.tokens.map((token) => token.text).join("")).join("\n"),
    "package main\n\nfunc main() {}\n",
  );
  const ts = await highlightCode("let a = 1;", "typescript");
  assert.equal(ts.length, 1);
});
