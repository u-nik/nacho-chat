import assert from "node:assert/strict";
import test from "node:test";
import { parseReadReply, parseReadRequest } from "../../src/lib/markdown-protocol.ts";

test("the worker only accepts requests with a number, a text and whether it may have formulas", () => {
  const request = { id: 3, text: "**a**", formulas: true };
  assert.deepEqual(parseReadRequest(request), request);
  for (const data of [null, "text", { ...request, id: "3" }, { ...request, text: 3 }, { id: 3, text: "a" }]) {
    assert.equal(parseReadRequest(data), null);
  }
});

test("the page only accepts from the worker what is a result or the ready signal", () => {
  assert.deepEqual(parseReadReply({ type: "ready" }), { type: "ready" });
  const reply = { type: "read", id: 1, ms: 4.2, reading: { markdown: true, code: [[0, 3]] } };
  assert.deepEqual(parseReadReply(reply), reply);
  for (const data of [
    null,
    { type: "read", id: 1, ms: 1 },
    { type: "read", id: 1, ms: "1", reading: { markdown: true, code: [] } },
    { type: "read", id: 1, ms: 1, reading: { markdown: "ja", code: [] } },
    { type: "read", id: 1, ms: 1, reading: { markdown: true, code: [[0]] } },
    { type: "other" },
  ]) {
    assert.equal(parseReadReply(data), null, JSON.stringify(data));
  }
});
