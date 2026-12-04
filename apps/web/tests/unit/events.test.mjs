import assert from "node:assert/strict";
import test from "node:test";
import { parseEvent } from "../../src/lib/realtime/events.ts";

test("liest das hello-Event und lässt zusätzliche Felder fallen", () => {
  assert.deepEqual(parseEvent('{"type":"hello","build":"1.2.3","neu":true}'), { type: "hello", build: "1.2.3" });
});

test("unbekannte Typen werden ignoriert", () => {
  assert.equal(parseEvent('{"type":"message.created","id":"x"}'), null);
});

test("kaputte und binäre Frames werden ignoriert", () => {
  assert.equal(parseEvent("{"), null);
  assert.equal(parseEvent("null"), null);
  assert.equal(parseEvent(new ArrayBuffer(4)), null);
  assert.equal(parseEvent('{"type":"hello"}'), null);
});
