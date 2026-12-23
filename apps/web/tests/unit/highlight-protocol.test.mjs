import assert from "node:assert/strict";
import test from "node:test";
import { parseHighlightReply, parseHighlightRequest } from "../../src/lib/highlight-protocol.ts";

test("a request names a language with its rules, or a block in a known language", () => {
  const rules = [{ name: "yaml", scopeName: "source.yaml", patterns: [], repository: {} }];
  const language = { type: "language", language: "yaml", wide: false, rules };
  assert.deepEqual(parseHighlightRequest(language), language);
  const code = { type: "code", id: 1, code: "a: 1", language: "yaml" };
  assert.deepEqual(parseHighlightRequest(code), code);
  for (const wrong of [
    null,
    "code",
    {},
    { ...code, language: "cobol" },
    { ...code, id: "1" },
    { ...code, code: null },
    { ...code, type: "read" },
    { ...language, rules: [{ name: "yaml" }] },
    { ...language, rules: undefined },
    { ...language, wide: undefined },
  ]) {
    assert.equal(parseHighlightRequest(wrong), null, JSON.stringify(wrong));
  }
});

test("a reply says that the worker is ready, or carries the lines of a block or null", () => {
  assert.deepEqual(parseHighlightReply({ type: "ready" }), { type: "ready" });
  const lines = [
    { start: 0, tokens: [{ start: 0, text: "a", color: "var(--code-token-keyword)" }] },
    { start: 2, tokens: [{ start: 2, text: "b", color: null }] },
    { start: 4, tokens: [] },
  ];
  const reply = { type: "highlighted", id: 1, lines };
  assert.deepEqual(parseHighlightReply(reply), reply);
  assert.deepEqual(parseHighlightReply({ ...reply, lines: null }), { ...reply, lines: null });
  for (const wrong of [
    null,
    "ready",
    {},
    { ...reply, id: undefined },
    { ...reply, lines: undefined },
    { ...reply, lines: [{ start: 0 }] },
    { ...reply, lines: [{ start: 0, tokens: [{ start: 0, text: "a" }] }] },
  ]) {
    assert.equal(parseHighlightReply(wrong), null, JSON.stringify(wrong));
  }
});
